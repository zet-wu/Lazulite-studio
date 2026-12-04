import threading
import time
from zipfile import ZipFile

import pytest
import yaml

from server.tests.test_project_resources import HEADERS, binding, upload
from server.tests.test_vocals import setup, wait
from server.worker_process import WorkerCancelled


@pytest.fixture
def catalog(tmp_path, monkeypatch):
    root = tmp_path / 'models'
    model = root / 'GAME-1.0-small'
    model.mkdir(parents=True)
    encoder = {'cls': 'modules.backbones.EBF.EBFBackbone', 'kwargs': {}}
    estimator = {'cls': 'modules.backbones.ebf_with_joint_attention.JEBFBackbone', 'kwargs': {}}
    config = {
        'model': {'mode': 'd3pm', 'use_languages': True, 'num_languages': 127,
                  'region_cycle_len': 3, 'in_dim': 80, 'embedding_dim': 128,
                  'estimator_out_dim': 257, 'encoder': encoder, 'segmenter': encoder, 'estimator': estimator},
        'inference': {'midi_min': 0., 'midi_max': 128., 'midi_num_bins': 257, 'midi_std': .5,
                      'features': {'audio_sample_rate': 44100, 'hop_size': 441, 'fft_size': 2048, 'win_size': 2048,
                                   'spectrogram': {'type': 'mel', 'num_bins': 80, 'fmin': 0., 'fmax': 8000.}}},
    }
    (model / 'config.yaml').write_text(yaml.safe_dump(config))
    (model / 'lang_map.json').write_text('{"ja":2}')
    weights = model / 'model.pt'
    with ZipFile(weights, 'w') as archive:
        archive.writestr('model/data.pkl', 'inference is substituted for task lifecycle tests')
    monkeypatch.setenv('STUDIO_PITCH_MODELS_DIR', str(root))
    return weights


def ready_vocal(client):
    response = client.post('/api/v1/projects/p/jobs/vocal', json={'params': {'asset_id': 'p'}}, headers=HEADERS)
    assert response.status_code == 202, response.text
    assert wait(client, response.json()['id'])['status'] == 'succeeded'
    return client.get('/api/v1/projects/p/vocals').json()['items'][0]['id']


def test_catalog_distinguishes_missing_and_invalid_weights(tmp_path, catalog):
    client, _ = setup(tmp_path)
    with client:
        body = client.get('/api/v1/pitch-models').json()
        assert body['recommended_model_id'] == 'GAME-1.0-small'
        assert [item['status'] for item in body['items']] == ['ready', 'missing', 'missing']
        assert body['items'][0]['license'] == 'CC-BY-NC-SA-4.0'
        catalog.write_text('not a torch archive')
        assert client.get('/api/v1/pitch-models?refresh=true').json()['items'][0]['status'] == 'invalid'


def test_pitch_job_binding_cache_cancel_replace_and_delete(tmp_path, catalog, monkeypatch):
    entered = threading.Event()
    block = threading.Event()

    def calculate(_worker, request, emit, cancelled):
        assert request['language'] == 'ja'
        assert request['device'] == 'cpu'
        if block.is_set():
            entered.set()
            deadline = time.monotonic() + 3
            while time.monotonic() < deadline:
                if cancelled():
                    raise WorkerCancelled()
                time.sleep(.02)
            raise AssertionError('cancellation was not delivered')
        return {'notes': [{'onset_ms': 120, 'offset_ms': 500, 'pitch': 63.125},
                          {'onset_ms': 600, 'offset_ms': 900, 'pitch': 65.5}]}

    client, _ = setup(tmp_path)
    with client:
        vocal_id = ready_vocal(client)
        monkeypatch.setattr('server.pitch.WorkerProcess.run', calculate)
        base = '/api/v1/projects/p'
        before = client.get(base + '/document').json()
        args = {'asset_id': 'p', 'vocal_result_id': vocal_id, 'device': 'cpu', 'language': 'ja'}
        lookup = {'asset_id': 'p', 'vocal_result_id': vocal_id}
        assert client.get(base + '/pitch', params=lookup).json()['code'] == 'pitch_not_available'
        wrong = client.post(base + '/jobs/pitch', json={'params': {**args, 'vocal_result_id': 'foreign'}}, headers=HEADERS)
        assert wrong.json()['code'] == 'pitch_vocal_unavailable'
        headers = {**HEADERS, 'idempotency-key': 'pitch-request'}
        started = client.post(base + '/jobs/pitch', json={'params': args}, headers=headers)
        assert started.status_code == 202, started.text
        jid = started.json()['id']
        assert wait(client, jid)['status'] == 'succeeded'
        assert client.post(base + '/jobs/pitch', json={'params': args}, headers=headers).json()['id'] == jid
        result = client.get('/api/v1/jobs/' + jid + '/result').json()
        assert result['kind'] == 'pitch' and result['note_count'] == 2 and 'notes' not in result
        track = client.get(base + '/pitch', params={**lookup, 'start_ms': 220, 'end_ms': 450}).json()
        assert track['binding'] == {'project_id': 'p', 'asset_id': 'p', 'vocal_result_id': vocal_id}
        assert track['notes'] == [{'onset_ms': 120, 'offset_ms': 500, 'pitch': 63.125}]
        assert track['presence_ranges'] == [[22, 45]]
        assert client.get(base + '/pitch', params={**lookup, 'start_ms': 100}).status_code == 422

        block.set()
        second = client.post(base + '/jobs/pitch', json={'params': args}, headers=HEADERS).json()['id']
        assert entered.wait(2)
        assert client.post(base + '/jobs/pitch', json={'params': args}, headers=HEADERS).json()['code'] == 'project_busy'
        assert client.post('/api/v1/jobs/' + second + '/cancel', headers=HEADERS).status_code == 200
        assert wait(client, second)['status'] == 'cancelled'
        assert client.get(base + '/pitch', params=lookup).json()['job_id'] == jid
        assert client.get(base + '/document').json() == before

        path = tmp_path / 'projects' / 'p' / 'pitch' / (jid + '.json')
        assert path.is_file()
        new_asset = upload(client)
        assert client.post(base + '/music', json=binding(client, 'p', new_asset), headers=HEADERS).status_code == 200
        assert not path.exists()
        assert client.get(base + '/pitch', params=lookup).json()['code'] == 'source_conflict'
        assert client.delete(base, headers=HEADERS).status_code == 200
        assert not path.parent.parent.exists()
