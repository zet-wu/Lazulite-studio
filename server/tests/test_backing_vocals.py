"""Cascade reuse and consistent in-memory backing media across consumers."""
import json
import uuid
import numpy as np
import pytest
from server.tests.test_vocals import setup, wait, Separator
from server.vocals import VocalRunner
from server.studio.media_lifetime import MediaLifetime


def test_reverse_cascade_reuses_lead_raw_audio_and_releases_mid_cache(tmp_path, monkeypatch):
    calls = []
    class Counting(Separator):
        def separate(self, audio):
            calls.append(audio.samples.copy())
            return super().separate(audio)
    monkeypatch.setattr('server.vocal_models.VocalModels.capture', lambda self, kind=None: {'type': kind or 'demucs', 'name': kind or 'demucs', 'config': {}, 'files': []})
    client, db = setup(tmp_path, Counting)
    with client:
        pid = '/api/v1/projects/p'
        asset = client.get(pid).json()['asset']['id']
        page = str(uuid.uuid4())
        client.put(pid+'/media-users/'+page, headers={'origin':'http://studio'})
        def run(weight=1., force=False):
            reply = client.post(pid+'/jobs/vocal', json={'params': {'asset_id': asset, 'model_id':'bs-karaoke', 'extract_backing':True, 'backing_mid_weight':weight, 'force_separation':force}}, headers={'origin':'http://studio'})
            assert reply.status_code == 202, reply.text
            job = reply.json()['id']
            status = wait(client, job)
            assert status['status'] == 'succeeded', status
            return client.get('/api/v1/jobs/'+job+'/result').json()
        first = run()
        assert len(calls) == 2  # Lead model is also the selected primary model.
        assert calls[0].shape == calls[1].shape == (2, 88200)
        lead = Counting().separate(__import__('lazulite.models.audio', fromlist=['AudioBuffer']).AudioBuffer(calls[0],44100,'x'))
        np.testing.assert_array_equal(calls[1], calls[0] - lead.samples)
        calls.pop()
        rid = first['backing_analysis_id']
        runner = VocalRunner(db, tmp_path/'projects', cleanup=False)
        _, metadata = runner.get('p', rid)
        assert metadata['track_role'] == 'backing' and not metadata['analysis_config']['center_bias']
        raw = runner.audio_path('p', metadata)
        before = (raw.stat().st_mtime_ns, raw.read_bytes())
        second = run(2.)
        assert len(calls) == 2
        _, updated = runner.get('p', second['backing_analysis_id'])
        assert updated['audio_result_id'] == rid
        assert before == (raw.stat().st_mtime_ns, raw.read_bytes())
        assert not (tmp_path/'projects/p/vocals'/updated['id']/'vocals.m4a').exists()
        spatial = client.get(pid+'/spatial-acoustics', params={'start_ms':0,'end_ms':1000,'vocal':updated['id'],'source_asset_id':asset})
        assert spatial.status_code == 200, spatial.text
        assert spatial.json()['stft_mid_bypassed'] is True
        # HTTP listening, PCM/spectrogram and forced alignment all resolve identical PCM.
        data = client.get(pid+f"/vocals/{updated['id']}/audio").content
        assert data[:4] == b'RIFF'
        ranged = client.get(pid+f"/audio?vocal={updated['id']}",headers={'range':'bytes=44-443'})
        assert ranged.status_code == 206 and ranged.content == data[44:444]
        pcm = client.get(pid+f"/pcm?vocal={updated['id']}&start_ms=0&end_ms=1000").content
        assert pcm == data[44:44+44100*4]
        lifetime = MediaLifetime(tmp_path/'projects')
        lifetime.heartbeat('p',page)
        resolver = VocalRunner(db,tmp_path/'projects',cleanup=False,media_lifetime=lifetime)
        samples, rate = resolver.resolve_vocal_audio('p',updated)
        assert rate == 44100 and samples.shape == (88200,2)
        np.testing.assert_array_equal(samples[:,0],samples[:,1])
        assert any('-mid-' in key for key in lifetime.entries['p'].media._resources)
        lifetime.leave('p',page)
        assert not lifetime.entries
        assert not list((tmp_path/'projects/p').rglob('*.wav'))
        third = run(2.,True)
        assert len(calls) == 4 and third['backing_analysis_id'] != rid


@pytest.mark.parametrize('params', [
    {'backing_mid_weight':True}, {'backing_mid_weight':-1}, {'backing_mid_weight':3.1},
    {'extract_backing':'yes'}, {'backing_stft_mid':1}, {'backing_lead_model':'missing'},
])
def test_backing_request_validation(tmp_path, params):
    client,_ = setup(tmp_path)
    with client:
        asset=client.get('/api/v1/projects/p').json()['asset']['id']
        assert client.post('/api/v1/projects/p/jobs/vocal',json={'params':{'asset_id':asset,**params}},headers={'origin':'http://studio'}).status_code==422


def test_backing_alignment_consumes_selected_audio_and_segments_with_cas(tmp_path, monkeypatch):
    from server.tests.test_alignment import prepare
    from server.alignment import run_alignment, AlignmentRunner
    from server.alignment_models import model_snapshot
    from server.revisions import RevisionStore
    from server import alignment_postprocessing
    from lazulite.alignment.japanese import backend
    from server.tests.test_alignment_compute import AcousticBackend
    client,db,revision=prepare(tmp_path,monkeypatch)
    root=tmp_path/'projects'
    with db.connect() as c: asset=c.execute("SELECT source_asset_id FROM projects WHERE id='p'").fetchone()[0]
    runner=VocalRunner(db,root,separator_factory=Separator,cleanup=False)
    result=runner.run_in_process('p',root/'p/source/original',{'asset_id':asset,'model_name':'test','device':'cpu','model_id':'bs-karaoke','extract_backing':True,'backing_lead_model':'bs-karaoke','backing_vocal_model':'demucs','backing_stft_mid':True,'backing_mid_weight':1.},'cascade',lambda *a:None,lambda:False)
    rid=result['backing_analysis_id']
    snapshot,_=AlignmentRunner(db,root).snapshot('p',revision)
    snapshot['acoustics']={'analysisId':result['analysis_id'],'segments':[{'id':'same','beginMs':100,'endMs':300}], 'backingAnalysisId':rid,'backingSegments':[{'id':'same','beginMs':600,'endMs':1400}]}
    store=RevisionStore(db,root)
    updated=store.create('p',snapshot,revision)['id']
    with pytest.raises(Exception): store.create('p',snapshot,revision)
    loaded,_=AlignmentRunner(db,root).snapshot('p',updated)
    assert loaded['acoustics']==snapshot['acoustics']
    monkeypatch.setattr(backend,'open_backend',lambda path,device:AcousticBackend(None))
    _,metadata=runner.get('p',rid)
    expected,rate=runner.resolve_vocal_audio('p',metadata)
    consumed=[]
    original=alignment_postprocessing.object_timings
    def capture(result,mapping,audio,*args,segments,**kwargs):
        np.testing.assert_array_equal(audio.samples,expected.T)
        assert audio.sample_rate==rate
        consumed.append([(s.core_start,s.core_end) for s in segments])
        return original(result,mapping,audio,*args,segments=segments,**kwargs)
    monkeypatch.setattr(alignment_postprocessing,'object_timings',capture)
    params={'audio_source':'vocals','vocal_result_id':rid,'crop_vocals':True,'scope_ids':None,'revision':updated,'asset_id':asset,'_model':model_snapshot(tmp_path/'models/model'),'convert_particles':True,'normalize_input':True,'strip_tone_digits':False,'smart_extend_applied':True,'use_hints':False,'line_blank':False,'rest_blank':False,'rest_token':False}
    output=run_alignment({'database':str(db.path),'root':str(root),'project_id':'p','params':params,'asset_path':str(root/'p/source/original'),'job_id':'align-backing'},lambda *a:None,lambda:False)
    assert consumed==[[(.6,1.4)]] and output['acoustics'] is None
    AlignmentRunner(db,root).validate_vocal('p',rid,asset)
    with pytest.raises(ValueError): AlignmentRunner(db,root).validate_vocal('p',rid,'other-source')


def test_backing_device_failure_preserves_primary_audio_for_cpu_retry(tmp_path):
    from server.runtime_devices import DeviceFailure
    client,db=setup(tmp_path)
    calls=[]
    class Failing(Separator):
        def separate(self,audio): raise RuntimeError('CUDA out of memory')
        def close(self): calls.append('closed')
    def factory(): return Failing() if calls else (calls.append('primary') or Separator())
    runner=VocalRunner(db,tmp_path/'projects',separator_factory=factory,cleanup=False)
    with db.connect() as c: asset=c.execute("SELECT source_asset_id FROM projects WHERE id='p'").fetchone()[0]
    params={'asset_id':asset,'model_name':'test','model_id':'demucs','device':'cuda','extract_backing':True,'backing_lead_model':'bs-karaoke','backing_vocal_model':'demucs','backing_stft_mid':True,'backing_mid_weight':1.}
    with pytest.raises(DeviceFailure): runner.run_in_process('p',tmp_path/'projects/p/source/original',params,'device-failure',lambda *a:None,lambda:False)
    row,metadata=runner.get('p','device-failure')
    assert row['status']=='separated' and runner.audio_available('p',metadata)
    assert calls==['primary','closed']


@pytest.mark.parametrize('force', [False, True])
def test_cpu_fallback_resumes_registered_primary_without_reencoding(tmp_path, monkeypatch, force):
    monkeypatch.setenv('STUDIO_COMPUTE_DEVICE', 'cuda')
    monkeypatch.setattr('server.vocal_models.VocalModels.capture', lambda self, kind=None: {'type':kind or 'demucs','name':kind or 'demucs','config':{},'files':[]})
    calls, attempts, encoded = [], [], []
    class FailBackingOnce(Separator):
        def separate(self, audio):
            calls.append(attempts[-1])
            if len(calls) == 2: raise RuntimeError('CUDA out of memory')
            return super().separate(audio)
    from server.vocal_audio import encode_vocals as original_encode
    original_run = VocalRunner.run
    def run(self, pid, path, params, jid, emit, cancelled):
        attempts.append(params['device'])
        return original_run(self, pid, path, params, jid, emit, cancelled)
    def encode(path, *args):
        encoded.append(path)
        return original_encode(path, *args)
    monkeypatch.setattr(VocalRunner, 'run', run)
    monkeypatch.setattr('server.vocal_audio.encode_vocals', encode)
    client, db = setup(tmp_path, FailBackingOnce)
    with client:
        response = client.post('/api/v1/projects/p/jobs/vocal', json={'params':{'asset_id':'p','model_id':'bs-karaoke','extract_backing':True,'force_separation':force}}, headers={'origin':'http://studio'})
        assert response.status_code == 202, response.text
        jid = response.json()['id']
        job = wait(client, jid)
        assert job['status'] == 'succeeded', job
        assert attempts == ['cuda', 'cpu'] and calls == ['cuda', 'cuda', 'cpu']
        assert [path.parent.name for path in encoded] == [jid, jid+'-backing']
        result = client.get('/api/v1/jobs/'+jid+'/result').json()
        assert result['analysis_id'] == jid and result['backing_analysis_id'] == jid+'-backing'
        with db.connect() as c:
            rows = c.execute('SELECT id,status,metadata_json FROM vocal_results').fetchall()
        assert len(rows) == 2 and all(row['status'] == 'ready' for row in rows)
        for row in rows:
            metadata = json.loads(row['metadata_json'])
            assert metadata['audio_result_id'] == row['id']
            assert (tmp_path/'projects/p/vocals'/row['id']/'vocals.m4a').is_file()
