import json

import numpy as np
import pytest

from lazulite.alignment.japanese.stages import AcousticResult, FrameMap
from lazulite.alignment.japanese.run import decode_japanese, finalize_japanese, JapaneseConfig
from lazulite.audio.concat import ConcatMap, Piece
from lazulite.models.japanese import JapaneseAlignmentRequest, JapaneseLine, JapaneseUnit
from server.alignment_phonetics import persist_phonetics, collect_phonetics
from server.tests.test_vocals import setup
from server.tests.test_project_resources import client_for, upload, binding, HEADERS
from server.project_document import initial_project
from server.db import Database


def seed(db, jid='job', status='succeeded', kind='alignment', created='2026-12-03'):
    params = {'_model': {'name': 'NextFire', 'type': 'wav2vec2-ctc', 'path': '/private/model'},
              'convert_particles': True, 'latin_normalize': True, 'strip_tone_digits': False}
    with db.transaction() as conn:
        conn.execute('INSERT INTO jobs(id,project_id,kind,status,request_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
                     (jid, 'p', kind, status, json.dumps(params), created, created))


def cache(root, jid='job'):
    probabilities = np.full((10, 3), .01)
    for frame, token in enumerate([0, 1, 1, 0, 2, 2, 0, 0, 0, 0]):
        probabilities[frame, token] = .98
    acoustic = AcousticResult(np.log(probabilities).astype(np.float32), {'a': 1, 'b': 2}, 0,
        FrameMap(1000, 100, 100), ConcatMap(1000, 1000, (Piece(0, 1000, 0, 1000),)), 1)
    request = JapaneseAlignmentRequest((JapaneseLine('line', 'aa', (JapaneseUnit('unit', (0, 2), 'aa', 'latin', 'body'),)),))
    decoded = decode_japanese(acoustic, request, config=JapaneseConfig(hint_mode='off'))
    snapshot = initial_project('<tt xmlns="http://www.w3.org/ns/ttml"><body><p xml:id="skipped">x</p><p xml:id="line">aa</p></body></tt>')
    persist_phonetics(root / 'projects', 'p', jid, acoustic, decoded, finalize_japanese(decoded), snapshot)


def test_summary_anomalies_full_and_read_only(tmp_path):
    client, db = setup(tmp_path)
    with client:
        seed(db); cache(tmp_path)
        before = client.get('/api/v1/projects/p/document').json()
        endpoint = '/api/v1/jobs/job/phonetics'
        summary = client.post(endpoint, json={})
        assert summary.status_code == 200, summary.text
        data = summary.json()
        assert data['detail'] == 'summary' and data['model']['is_japanese_specialized']
        assert data['lines'][0]['line_number'] == 2
        assert data['lines'][0]['low_chars'][0]['top1'] == 'b'
        assert 'units' not in data['lines'][0] and '/private' not in summary.text
        assert len(client.post(endpoint, json={'detail': 'anomalies'}).json()['lines']) == 1
        assert client.post(endpoint, json={'detail': 'anomalies', 'low_confidence_threshold': 0}).json()['lines'] == []
        full = client.post(endpoint, json={'detail': 'full', 'line_ids': ['line'], 'padding_ms': 0,
                                           'candidates': [{'reading': 'ab'}, {'reading': 'aa'}]})
        assert full.status_code == 200, full.text
        row = full.json()['lines'][0]
        assert row['units'][0]['chars'] and row['decoded_peaks']
        assert row['candidates'][0]['total_logp'] > row['candidates'][1]['total_logp']
        window = client.post(endpoint, json={'start_ms': 0, 'end_ms': 800, 'padding_ms': 0,
                                             'candidates': [{'reading': 'ab'}]}).json()
        assert window['window']['decoded_romaji'] == 'ab'
        assert window['window']['actual_range_ms'] == [0, 800]
        assert window['lines'][0]['units'][0]['chars']
        empty = client.post(endpoint, json={'start_ms': 1100, 'end_ms': 1200, 'padding_ms': 0})
        assert empty.status_code == 422
        assert client.get('/api/v1/projects/p/document').json() == before
        with db.connect() as conn:
            assert conn.execute("SELECT count(*) FROM job_acknowledgements WHERE job_id='job'").fetchone()[0] == 0
        # Applied jobs remain queryable and independent of the current document revision.
        assert client.post('/api/v1/jobs/job/acknowledge', json={'state': 'applied'}, headers=HEADERS).status_code == 200
        assert client.post(endpoint, json={}).status_code == 200


@pytest.mark.parametrize('body', [
    {'detail': 'full'}, {'detail': 'full', 'line_ids': list('abcdef')},
    {'start_ms': 0}, {'start_ms': 10, 'end_ms': 10}, {'start_ms': 0, 'end_ms': 15001},
    {'start_ms': 0, 'end_ms': 100, 'line_ids': ['line']}, {'line_ids': ['line', 'line']},
    {'candidates': [{'reading': 'a'}]},
    {'line_ids': ['line'], 'candidates': [{'reading': 'a'}] * 6},
    {'line_ids': ['line'], 'candidates': [{'reading': ''}]}, {'padding_ms': 2001}, {'low_confidence_threshold': 1.1},
])
def test_query_boundaries(tmp_path, body):
    client, _ = setup(tmp_path)
    with client:
        assert client.post('/api/v1/jobs/absent/phonetics', json=body).status_code == 422


def test_job_errors_and_retention(tmp_path):
    client, db = setup(tmp_path)
    with client:
        assert client.post('/api/v1/jobs/missing/phonetics', json={}).json()['code'] == 'job_not_found'
        for jid, status, kind, code in [('old', 'succeeded', 'alignment', 'phonetics_not_available'),
                                      ('running', 'running', 'alignment', 'result_not_ready'),
                                      ('vocal', 'succeeded', 'vocal', 'invalid_job_kind')]:
            seed(db, jid, status, kind)
            assert client.post(f'/api/v1/jobs/{jid}/phonetics', json={}).json()['code'] == code
        for i in range(11):
            jid = f'j{i:02}'
            seed(db, jid, created=f'2026-12-03T00:00:{i:02}'); cache(tmp_path, jid)
        collect_phonetics(db, 'p', 'j10')
        directory = tmp_path / 'projects/p/alignment'
        assert len(list(directory.glob('*/emissions.npz'))) == 10
        assert (directory / 'j00/phonetics.json').is_file()
        assert client.post('/api/v1/jobs/j00/phonetics', json={}).status_code == 200
        assert client.post('/api/v1/jobs/j00/phonetics', json={'detail': 'full', 'line_ids': ['line']}).json()['code'] == 'phonetics_not_available'
        assert client.post('/api/v1/jobs/j10/phonetics', json={'line_ids': ['absent']}).json()['code'] == 'line_not_in_job'
        for status in ('failed', 'cancelled'):
            seed(db, status, status); cache(tmp_path, status)
            collect_phonetics(db, 'p', status)
            assert not (directory / status).exists()
        # A crash can leave a published directory or an unfinished atomic write.
        seed(db, 'interrupted', 'interrupted'); cache(tmp_path, 'interrupted')
        (directory / '.pending-crash').mkdir()
    with client_for(tmp_path) as restarted:
        assert not (directory / 'interrupted').exists()
        assert not (directory / '.pending-crash').exists()
        assert restarted.post('/api/v1/jobs/j10/phonetics', json={}).status_code == 200


def test_phonetics_requires_read_auth(tmp_path):
    from fastapi.testclient import TestClient
    from server.app import create_app
    from server.auth import Settings
    with TestClient(create_app(tmp_path, Settings(password='secret'))) as client:
        assert client.post('/api/v1/jobs/missing/phonetics', json={}).status_code == 401


def test_custom_summary_padding_preserves_long_line_coverage(tmp_path):
    client, db = setup(tmp_path)
    with client:
        seed(db)
        # A sustained 20 s line has an audible final consonant beyond the local-query bound.
        probabilities = np.tile([.98, .01, .01], (200, 1))
        probabilities[1] = [.01, .98, .01]
        probabilities[198] = [.01, .01, .98]
        acoustic = AcousticResult(np.log(probabilities).astype(np.float32), {'a': 1, 'b': 2}, 0,
            FrameMap(1000, 100, 100), ConcatMap(1000, 20000, (Piece(0, 20000, 0, 20000),)), 20)
        request = JapaneseAlignmentRequest((JapaneseLine('line', 'ab', (JapaneseUnit('u', (0, 2), 'ab', 'latin', 'body'),)),))
        decoded = decode_japanese(acoustic, request, config=JapaneseConfig(hint_mode='off'))
        snapshot = initial_project('<tt xmlns="http://www.w3.org/ns/ttml"><body><p xml:id="line">ab</p></body></tt>')
        persist_phonetics(tmp_path / 'projects', 'p', 'job', acoustic, decoded, finalize_japanese(decoded), snapshot)
        endpoint = '/api/v1/jobs/job/phonetics'
        summary = client.post(endpoint, json={'padding_ms': 0}).json()['lines'][0]
        assert summary['decoded_romaji'] == 'ab' and 'decoded_peaks' not in summary
        assert client.post(endpoint, json={'detail': 'full', 'line_ids': ['line']}).json()['code'] == 'phonetics_window_too_large'


def test_replacement_and_project_deletion_remove_cache(tmp_path):
    with client_for(tmp_path) as client:
        pid = client.post('/api/v1/projects', json={'name': 'song', 'upload_id': upload(client)}, headers=HEADERS).json()['id']
        directory = tmp_path / 'projects' / pid / 'alignment' / 'job'
        directory.mkdir(parents=True); (directory / 'emissions.npz').write_bytes(b'old')
        response = client.post(f'/api/v1/projects/{pid}/music', json=binding(client, pid, upload(client)), headers=HEADERS)
        assert response.status_code == 200, response.text
        assert not directory.exists()


def test_nextfire_specialized_prefers_package_id_and_falls_back_to_name(tmp_path):
    client, db = setup(tmp_path)
    with client:
        cases = [
            ('pkg-renamed', {'name': 'CustomJA', 'type': 'wav2vec2-ctc', 'package_id': 'nextfire', 'path': '/m'}, True),
            ('pkg-other', {'name': 'NextFire-Clone', 'type': 'wav2vec2-ctc', 'package_id': 'other', 'path': '/m'}, False),
            ('legacy-name', {'name': 'NextFire', 'type': 'wav2vec2-ctc', 'path': '/m'}, True),
        ]
        for jid, model_meta, expected in cases:
            params = {'_model': model_meta, 'convert_particles': True, 'latin_normalize': True, 'strip_tone_digits': False}
            with db.transaction() as conn:
                conn.execute('INSERT INTO jobs(id,project_id,kind,status,request_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
                             (jid, 'p', 'alignment', 'succeeded', json.dumps(params), '2026-12-03', '2026-12-03'))
            cache(tmp_path, jid)
            res = client.post(f'/api/v1/jobs/{jid}/phonetics', json={})
            assert res.status_code == 200
            assert res.json()['model']['is_japanese_specialized'] is expected
        directory.mkdir(parents=True); (directory / 'emissions.npz').write_bytes(b'new')
        assert client.delete(f'/api/v1/projects/{pid}', headers=HEADERS).status_code == 200
        assert not directory.exists()


def test_nextfire_specialized_prefers_package_id_and_falls_back_to_name(tmp_path):
    client, db = setup(tmp_path)
    with client:
        cases = [
            ('pkg-renamed', {'name': 'CustomJA', 'type': 'wav2vec2-ctc', 'package_id': 'nextfire', 'path': '/m'}, True),
            ('pkg-other', {'name': 'NextFire-Clone', 'type': 'wav2vec2-ctc', 'package_id': 'other', 'path': '/m'}, False),
            ('legacy-name', {'name': 'NextFire', 'type': 'wav2vec2-ctc', 'path': '/m'}, True),
        ]
        for jid, model_meta, expected in cases:
            params = {'_model': model_meta, 'convert_particles': True, 'latin_normalize': True, 'strip_tone_digits': False}
            with db.transaction() as conn:
                conn.execute('INSERT INTO jobs(id,project_id,kind,status,request_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
                             (jid, 'p', 'alignment', 'succeeded', json.dumps(params), '2026-12-03', '2026-12-03'))
            cache(tmp_path, jid)
            res = client.post(f'/api/v1/jobs/{jid}/phonetics', json={})
            assert res.status_code == 200
            assert res.json()['model']['is_japanese_specialized'] is expected
