import io
from urllib.parse import unquote
import json
import numpy as np
import soundfile as sf
from lazulite.models.audio import AudioBuffer
from server.tests.test_vocals import setup,wait,Separator


def test_source_vocals_and_centered_backing_download_share_listening_audio(tmp_path,monkeypatch):
    class Wide(Separator):
        def separate(self,audio):
            t=np.arange(audio.samples.shape[1])
            mid=.15*np.sin(t*.07);side=.25*np.sin(t*.13)
            return AudioBuffer(np.stack([mid+side,mid-side]).astype(np.float32),audio.sample_rate,audio.source_id)
    monkeypatch.setattr('server.vocal_models.VocalModels.capture',lambda self,kind=None:{'type':kind or 'demucs','name':kind or 'demucs','config':{},'files':[]})
    client,db=setup(tmp_path,Wide)
    with db.transaction() as c:c.execute("UPDATE assets SET filename='原曲 Test.wav' WHERE id='p'")
    with client:
        url='/api/v1/projects/p'
        source=client.get(url+'/audio/file')
        assert source.status_code==200 and source.content==(tmp_path/'projects/p/source/original').read_bytes()
        assert "filename*=UTF-8''" in source.headers['content-disposition']
        assert '原曲 Test.wav' in unquote(source.headers['content-disposition'])
        assert client.get(url+'/audio/file',headers={'range':'bytes=0-15'}).content==source.content[:16]
        task=client.post(url+'/jobs/vocal',json={'params':{'asset_id':'p','model_id':'bs-karaoke','extract_backing':True}},headers={'origin':'http://studio'}).json()
        assert wait(client,task['id'])['status']=='succeeded'
        result=client.get('/api/v1/jobs/'+task['id']+'/result').json()
        lead=client.get(url+f"/vocals/{result['analysis_id']}/file")
        assert lead.headers['content-type']=='audio/mp4' and 'vocals.m4a' in lead.headers['content-disposition']
        rid=result['backing_analysis_id'];bg=client.get(url+f'/vocals/{rid}/file')
        assert bg.status_code==200 and bg.headers['content-type']=='audio/wav' and 'backing.wav' in bg.headers['content-disposition']
        assert bg.content==client.get(url+f'/vocals/{rid}/audio').content
        partial=client.get(url+f'/vocals/{rid}/file',headers={'range':'bytes=44-143'})
        assert partial.status_code==206 and partial.content==bg.content[44:144]
        from server.vocals import VocalRunner
        from server.vocal_audio import asset,analysis_samples
        from server.studio.media import MediaService
        from dataclasses import replace
        runner=VocalRunner(db,tmp_path/'projects',cleanup=False);_,metadata=runner.get('p',rid)
        raw_path=runner.audio_path('p',metadata);raw_asset=replace(asset(raw_path,metadata),mid_weight=None,content_hash='raw')
        raw=analysis_samples(MediaService(tmp_path/'projects/p').playback_proxy(raw_asset))
        heard,rate=sf.read(io.BytesIO(bg.content))
        assert rate==44100 and np.array_equal(heard[:,0],heard[:,1])
        assert np.max(np.abs(raw[:,0]-raw[:,1]))>.1
        assert not list((tmp_path/'projects/p').rglob('*.wav'))
