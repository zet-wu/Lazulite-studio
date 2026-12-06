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

    client, db = setup(tmp_path)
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

        import json
        from server.pitch import load_cached_pitch
        path = tmp_path / 'projects' / 'p' / 'pitch' / (jid + '.json')
        cached = path.read_text()
        # Validate damaged cache data once, at the shared read boundary.
        payload = json.loads(cached)
        damaged = ['{broken', '[]', {**payload, 'notes':None},
                   {**payload, 'binding':{**payload['binding'], 'asset_id':'foreign'}},
                   {**payload, 'job_id':'foreign'}, {**payload, 'model_id':''},
                   {**payload, 'model_id':123}]
        for note in ({}, None, {'onset_ms':'120','offset_ms':500},
                     {'onset_ms':True,'offset_ms':500}, {'onset_ms':120,'offset_ms':None},
                     {'onset_ms':120,'offset_ms':float('nan')}, {'onset_ms':120,'offset_ms':float('inf')},
                     {'onset_ms':-1,'offset_ms':500}, {'onset_ms':500,'offset_ms':120},
                     {'onset_ms':120,'offset_ms':120}):
            damaged.append({**payload, 'notes':[note]})
        for value in damaged:
            path.write_text(value if isinstance(value, str) else json.dumps(value))
            assert client.get(base + '/pitch', params={**lookup,'start_ms':0,'end_ms':1000}).status_code == 404
        path.write_text(cached)
        assert load_cached_pitch(db, 'p', 'p', 'foreign') is None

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


@pytest.mark.parametrize('fails', [False, True])
def test_vocal_success_enqueues_independent_pitch_and_isolates_failure(tmp_path, catalog, monkeypatch, fails):
    calls = []
    def calculate(_worker, request, emit, cancelled):
        calls.append(request['vocal_result_id'])
        if fails: raise RuntimeError('pitch inference failed')
        return {'notes': []}
    monkeypatch.setattr('server.pitch.WorkerProcess.run', calculate)
    client, _ = setup(tmp_path)
    with client:
        response = client.post('/api/v1/projects/p/jobs/vocal', json={'params': {'asset_id':'p', 'auto_analyze_pitch':True}}, headers=HEADERS)
        jid=response.json()['id']
        assert wait(client,jid)['status']=='succeeded'
        deadline=time.monotonic()+3
        while time.monotonic()<deadline:
            jobs=client.get('/api/v1/projects/p/jobs').json()['items']
            children=[job for job in jobs if job['kind']=='pitch']
            if children: break
            time.sleep(.01)
        assert len(children)==1
        child=wait(client,children[0]['id'])
        assert child['status']==('failed' if fails else 'succeeded')
        assert child['request']['parent_job_id']==jid
        assert client.get('/api/v1/jobs/'+jid).json()['status']=='succeeded'
        assert calls and client.get('/api/v1/projects/p/vocals').json()['items'][0]['status']=='ready'


def test_pitch_batch_serializes_tracks_and_retains_idempotent_intent(tmp_path, catalog, monkeypatch):
    calls=[]
    monkeypatch.setattr('server.pitch.WorkerProcess.run', lambda _self, request, emit, cancelled: calls.append(request['vocal_result_id']) or {'notes':[]})
    client, db=setup(tmp_path)
    with client:
        rid=ready_vocal(client)
        # A second ready result references the same immutable fixture audio.
        import json
        with db.transaction() as c:
            row=c.execute('SELECT * FROM vocal_results WHERE id=?',(rid,)).fetchone()
            meta=json.loads(row['metadata_json']);meta['id']='backing';meta['track_role']='backing'
            c.execute('INSERT INTO vocal_results VALUES(?,?,?,?,?,?)',('backing','p','p','ready',row['directory'],json.dumps(meta)))
        params={'asset_id':'p','vocal_result_ids':[rid,'backing']}
        headers={**HEADERS,'idempotency-key':'two-tracks'}
        result=client.post('/api/v1/projects/p/jobs/pitch',json={'params':params},headers=headers)
        assert result.status_code==202,result.text
        first=result.json()['id']
        wait(client,first)
        children=[job for job in client.get('/api/v1/projects/p/jobs').json()['items'] if job['kind']=='pitch' and job['id']!=first]
        assert len(children)==1
        assert wait(client,children[0]['id'])['status']=='succeeded'
        assert calls==[rid,'backing']
        assert client.post('/api/v1/projects/p/jobs/pitch',json={'params':params},headers=headers).json()['id']==first
        assert len([job for job in client.get('/api/v1/projects/p/jobs').json()['items'] if job['kind']=='pitch'])==2


def test_pitch_directory_uses_portable_settings_boundary(tmp_path):
    from server.pitch_models import PitchModels
    from server.runtime_settings import RuntimeSettings
    settings=RuntimeSettings(tmp_path/'settings.json')
    models=PitchModels(settings,tmp_path)
    default=tmp_path/'pitch-models';default.mkdir()
    custom=tmp_path/'external';custom.mkdir()
    models.apply(str(custom));assert models.directory()==custom
    models.apply(None);assert models.directory()==default
    assert 'pitch.models_dir' not in settings.read()['values']
    with pytest.raises(ValueError): models.apply('relative')


def test_backing_separation_enqueues_both_tracks_after_vocal_success(tmp_path,catalog,monkeypatch):
    monkeypatch.setattr('server.vocal_models.VocalModels.capture', lambda self,kind=None:{'type':kind or 'demucs','name':kind or 'demucs','config':{},'files':[]})
    calls=[]
    def calculate(_worker,request,emit,cancelled):
        calls.append(request['vocal_result_id']);return {'notes':[]}
    monkeypatch.setattr('server.pitch.WorkerProcess.run',calculate)
    client,_=setup(tmp_path)
    with client:
        response=client.post('/api/v1/projects/p/jobs/vocal',json={'params':{'asset_id':'p','extract_backing':True,'auto_analyze_pitch':True}},headers=HEADERS)
        assert response.status_code==202,response.text
        jid=response.json()['id'];assert wait(client,jid)['status']=='succeeded'
        result=client.get('/api/v1/jobs/'+jid+'/result').json()
        deadline=time.monotonic()+3
        while len(calls)<2 and time.monotonic()<deadline:time.sleep(.01)
        assert calls==[result['analysis_id'],result['backing_analysis_id']]
        jobs=client.get('/api/v1/projects/p/jobs').json()['items']
        assert all(wait(client,job['id'])['status']=='succeeded' for job in jobs)


@pytest.mark.parametrize('model_ready',[True,False])
def test_uploaded_vocal_continues_pitch_only_with_ready_model(tmp_path,catalog,monkeypatch,model_ready):
    import io
    import numpy as np
    import soundfile as sf
    if not model_ready: catalog.unlink()
    monkeypatch.setattr('server.pitch.WorkerProcess.run',lambda *args:{'notes':[]})
    def forbidden(): raise AssertionError('uploaded vocals do not use a separator')
    client,_=setup(tmp_path,forbidden)
    audio=io.BytesIO();sf.write(audio,.2*np.sin(np.arange(48000)*.1),48000,format='WAV')
    with client:
        uid=client.post('/api/v1/uploads',files={'file':('external.wav',audio.getvalue(),'audio/wav')},headers=HEADERS).json()['id']
        reply=client.post('/api/v1/projects/p/jobs/vocal',json={'params':{'asset_id':'p','upload_id':uid,'offset_ms':250,'auto_analyze_pitch':True}},headers=HEADERS)
        jid=reply.json()['id'];assert wait(client,jid)['status']=='succeeded'
        deadline=time.monotonic()+3
        while True:
            jobs=client.get('/api/v1/projects/p/jobs').json()['items']
            pitch=[job for job in jobs if job['kind']=='pitch']
            if not model_ready or pitch or time.monotonic()>=deadline: break
            time.sleep(.01)
        assert len(pitch)==int(model_ready)
        if model_ready:
            assert wait(client,pitch[0]['id'])['status']=='succeeded'
            assert pitch[0]['request']['parent_job_id']==jid
            assert pitch[0]['request']['vocal_result_id']==client.get('/api/v1/jobs/'+jid+'/result').json()['analysis_id']


@pytest.mark.parametrize('model_ready,enqueue_error', [(True,False),(False,False),(True,True)])
def test_inline_alignment_separation_continues_pitch_once(tmp_path,catalog,monkeypatch,model_ready,enqueue_error):
    from lazulite.audio import separation
    from lazulite.alignment.japanese import backend
    from server.tests.test_alignment import prepare
    from server.tests.test_alignment_compute import AcousticBackend
    from server.tests.test_vocals import Separator
    from server.alignment import AlignmentRunner, run_alignment
    from server.revisions import RevisionStore
    if not model_ready: catalog.unlink()
    client, db, revision = prepare(tmp_path,monkeypatch)
    monkeypatch.setattr(separation,'DemucsSeparator',lambda config:Separator())
    monkeypatch.setattr(backend,'open_backend',lambda path,device:AcousticBackend(None))
    monkeypatch.setattr(AlignmentRunner,'run',lambda self,pid,asset_path,params,jid,emit,cancelled:
        run_alignment({'database':str(db.path),'root':str(tmp_path/'projects'),'project_id':pid,
                       'asset_path':str(asset_path),'params':params,'job_id':jid},emit,cancelled))
    calls=[]
    monkeypatch.setattr('server.pitch.WorkerProcess.run',lambda self,request,*args: calls.append(request['vocal_result_id']) or {'notes':[]})
    if enqueue_error:
        def unavailable(*args): raise RuntimeError('injected enqueue failure')
        monkeypatch.setattr('server.pitch.PitchRunner.automatic_requests',unavailable)
    with client:
        def align(revision):
            model=client.get('/api/v1/alignment-models').json()['items'][0]['id']
            preview=client.get('/api/v1/projects/p/alignment-preview',params={'revision':revision,'model':model,'smart_extend':'on'}).json()
            params={'revision':revision,'model_preview':preview['model_preview'],'convert_particles':True,
                    'normalize_input':True,'strip_tone_digits':False,'smart_extend':'on',
                    'use_hints':False,'line_blank':False,'rest_blank':False,'rest_token':False,
                    'clear_unmatched':False,'merge_short_gaps':False,'gap_threshold_ms':500}
            reply=client.post('/api/v1/projects/p/jobs/alignment',json={'params':params},headers=HEADERS)
            assert reply.status_code==202,reply.text
            jid=reply.json()['id'];assert wait(client,jid)['status']=='succeeded'
            return jid,client.get('/api/v1/jobs/'+jid+'/result').json()
        jid,result=align(revision)
        assert result['acoustics'] and result['vocal_result_id']
        assert result['smart_extend']['fallback_reason']=='pitch_not_available'
        # JobService.close waits for automatic continuations too; poll while it runs.
        deadline=time.monotonic()+3
        while True:
            jobs=client.get('/api/v1/projects/p/jobs').json()['items']
            children=[job for job in jobs if job['kind']=='pitch']
            if children or not model_ready or enqueue_error or time.monotonic()>=deadline: break
            time.sleep(.01)
        assert len(children)==int(model_ready and not enqueue_error)
        if children:
            assert wait(client,children[0]['id'])['status']=='succeeded'
            assert children[0]['request']['parent_job_id']==jid
            assert calls==[result['vocal_result_id']]
        # Adopt the separated resource and re-align: no duplicate continuation.
        snapshot,_=AlignmentRunner(db,tmp_path/'projects').snapshot('p',revision)
        snapshot['acoustics']=result['acoustics']
        revision=RevisionStore(db,tmp_path/'projects').create('p',snapshot,revision)['id']
        _,second=align(revision)
        assert second['acoustics'] is None
        assert len([job for job in client.get('/api/v1/projects/p/jobs').json()['items'] if job['kind']=='pitch'])==len(children)
