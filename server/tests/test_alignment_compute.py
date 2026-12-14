"""Exercise the real service orchestration and Lazulite stages with small emissions."""
from dataclasses import replace
import numpy as np
import pytest
from server.tests.test_alignment import prepare
from server.tests.test_vocals import Separator
from server.revisions import RevisionStore
from server.alignment import run_alignment,AlignmentRunner
from lazulite.alignment.japanese.stages import FrameMap


class AcousticBackend:
    frames=FrameMap(8000,80,100)
    vocab={c:i for i,c in enumerate('abcdefghijklmnopqrstuvwxyz')}
    blank=26
    vocabulary_size=27
    special_tokens=()
    description={'adapter':'test-dynamic'}
    calls=0
    closes=0
    def __init__(self,config): pass
    def emissions(self,audio,**kw):
        AcousticBackend.calls+=1
        assert audio.sample_rate==8000
        return np.full((self.frames.count(audio.samples.shape[1]),27),-np.log(27),np.float32)
    def close(self): AcousticBackend.closes+=1


def test_independent_run_and_manual_resource_reuse(tmp_path,monkeypatch):
    from lazulite.audio import separation
    from lazulite.alignment.japanese import backend
    client,db,revision=prepare(tmp_path,monkeypatch)
    monkeypatch.setattr(separation,'DemucsSeparator',lambda config:Separator())
    monkeypatch.setattr(backend,'open_backend',lambda path,device:AcousticBackend(None))
    from server.alignment_models import model_snapshot
    selected=model_snapshot(tmp_path/'models/model')
    AcousticBackend.calls=AcousticBackend.closes=0
    with db.connect() as c:
        asset=c.execute("SELECT source_asset_id FROM projects WHERE id='p'").fetchone()[0]
    root=tmp_path/'projects'
    params={'audio_source':'vocals','crop_vocals':True,'scope_ids':None,'revision':revision,'asset_id':asset,'_model':selected,'convert_particles':True,'normalize_input':True,'strip_tone_digits':False,'smart_extend_applied':False,'use_hints':False,'line_blank':False,'rest_blank':False,'rest_token':False}
    request={'database':str(db.path),'root':str(root),'project_id':'p','params':params,
             'asset_path':str(root/'p/source/original'),'job_id':'first'}
    first=run_alignment(request,lambda *args:None,lambda:False)
    assert first['acoustics'] and first['alignment']['units']
    assert AcousticBackend.calls==AcousticBackend.closes==1
    snapshot,_=AlignmentRunner(db,root).snapshot('p',revision)
    snapshot['acoustics']={'analysisId':first['acoustics']['analysisId'],
                          'segments':[{'id':'manual','beginMs':500,'endMs':1200}]}
    revision=RevisionStore(db,root).create('p',snapshot,revision)['id']
    params['revision']=revision
    monkeypatch.setenv('STUDIO_VOCAL_MODEL','changed-generation-settings')
    def no_separation(*args): raise AssertionError('selected complete vocals must be consumed directly')
    monkeypatch.setattr(separation,'DemucsSeparator',no_separation)
    from server import alignment_postprocessing
    original_timings = alignment_postprocessing.object_timings
    consumed_segments = []
    def capture_timings(*args, segments, **kwargs):
        consumed_segments.append([(s.core_start, s.core_end) for s in segments])
        return original_timings(*args, segments=segments, **kwargs)
    monkeypatch.setattr(alignment_postprocessing, 'object_timings', capture_timings)
    params['smart_extend_applied'] = True
    second=run_alignment({**request,'job_id':'second'},lambda *args:None,lambda:False)
    assert consumed_segments == [[(.5, 1.2)]]
    assert second['acoustics'] is None
    assert second['alignment']['execution']['segment_source']=='manual'
    assert AcousticBackend.calls==AcousticBackend.closes==2
    # The persisted manual interval can exceed the media. Sampling intersects PCM.
    snapshot['acoustics']['segments'][0]['endMs']=999999
    params['revision']=RevisionStore(db,root).create('p',snapshot,revision)['id']
    third=run_alignment({**request,'job_id':'third'},lambda *args:None,lambda:False)
    assert third['acoustics'] is None
    assert third['alignment']['execution']['segment_source']=='manual'
    reopened,_=AlignmentRunner(db,root).snapshot('p',params['revision'])
    assert reopened['acoustics']['segments'][0]['endMs']==999999

    # Read actual job cache files through the same binding lookup as the pitch API.
    import json
    from server.pitch import cache_directory
    rid = first['vocal_result_id']
    notes = [{'onset_ms': 600, 'offset_ms': 1000, 'pitch': 60}]
    pitch = {'job_id':'pitch-cache', 'model_id':'GAME-1.0-small', 'notes':notes,
             'binding':{'project_id':'p', 'asset_id':asset, 'vocal_result_id':rid}}
    with db.transaction() as conn:
        conn.execute("INSERT INTO jobs(id,project_id,kind,status,request_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
                     ('pitch-cache','p','pitch','succeeded',json.dumps({'vocal_result_id':rid}),'now','now'))
    path = cache_directory(db, 'p') / 'pitch-cache.json'
    path.parent.mkdir(parents=True, exist_ok=True)
    consumed_notes = []
    def capture_notes(*args, notes=None, **kwargs):
        consumed_notes.append(notes)
        return original_timings(*args, notes=notes, **kwargs)
    monkeypatch.setattr(alignment_postprocessing, 'object_timings', capture_notes)
    for mode in ('valid','empty','wrong_asset','wrong_vocal','wrong_project','broken','missing','missing_job_id','missing_model_id','invalid_note','original','off'):
        payload = json.loads(json.dumps(pitch))
        if mode == 'empty': payload['notes'] = []
        if mode in ('missing_job_id', 'missing_model_id'): payload.pop(mode.removeprefix('missing_'))
        if mode == 'invalid_note': payload['notes'] = [{}]
        if mode.startswith('wrong_'):
            payload['binding'][{'wrong_asset':'asset_id','wrong_vocal':'vocal_result_id','wrong_project':'project_id'}[mode]] = 'foreign'
        path.write_text('{broken' if mode == 'broken' else json.dumps(payload))
        if mode == 'missing': path.unlink()
        params.update(audio_source='original' if mode == 'original' else 'vocals', smart_extend_applied=mode != 'off')
        result = run_alignment({**request,'job_id':mode},lambda *args:None,lambda:False)
        meta = result['smart_extend']
        assert meta['source'] == ('game_chain' if mode == 'valid' else 'off' if mode == 'off' else 'rms_fallback')
        assert meta['fallback_reason'] == (None if mode in ('valid','off') else 'pitch_empty' if mode == 'empty' else 'original_audio' if mode == 'original' else 'pitch_not_available')
        assert meta['pitch_job_id'] == ('pitch-cache' if mode in ('valid','empty') else None)
        assert meta['pitch_model_id'] == ('GAME-1.0-small' if mode in ('valid','empty') else None)
        assert consumed_notes[-1] == (notes if mode == 'valid' else None)
    assert first['smart_extend'] == {'applied':False,'source':'off','pitch_job_id':None,'pitch_model_id':None,'fallback_reason':None}
    assert second['smart_extend']['fallback_reason'] == 'pitch_not_available'



def test_backend_is_released_on_decode_failure(tmp_path,monkeypatch):
    from lazulite.audio import separation
    from lazulite.alignment.japanese import backend,run
    _,db,revision=prepare(tmp_path,monkeypatch)
    monkeypatch.setattr(separation,'DemucsSeparator',lambda config:Separator())
    monkeypatch.setattr(backend,'open_backend',lambda path,device:AcousticBackend(None))
    from server.alignment_models import model_snapshot
    selected=model_snapshot(tmp_path/'models/model')
    monkeypatch.setattr(run,'decode_japanese',lambda *a,**kw:(_ for _ in ()).throw(RuntimeError('injected')))
    with db.connect() as c: asset=c.execute("SELECT source_asset_id FROM projects WHERE id='p'").fetchone()[0]
    before=AcousticBackend.closes
    with pytest.raises(RuntimeError,match='injected'):
        run_alignment({'database':str(db.path),'root':str(tmp_path/'projects'),'project_id':'p',
            'params':{'audio_source':'vocals','crop_vocals':True,'scope_ids':None,'revision':revision,'asset_id':asset,'_model':selected,'convert_particles':True,'normalize_input':True,'strip_tone_digits':False,'smart_extend_applied':False,'use_hints':False,'line_blank':False,'rest_blank':False,'rest_token':False},
            'asset_path':str(tmp_path/'projects/p/source/original'),'job_id':'failed'},lambda *a:None,lambda:False)
    assert AcousticBackend.closes==before+1

@pytest.mark.parametrize('audio_source',['original','vocals'])
@pytest.mark.parametrize('crop',[False,True])
@pytest.mark.parametrize('local',[False,True,'row'])
def test_audio_source_crop_and_scope_are_independent(tmp_path,monkeypatch,audio_source,crop,local):
    from lazulite.audio import separation
    from lazulite.alignment.japanese import backend,run
    from server.alignment_models import model_snapshot
    from server.project_document import initial_project
    _,db,revision=prepare(tmp_path,monkeypatch)
    snapshot=initial_project('<tt xmlns="http://www.w3.org/ns/ttml" xmlns:studio="urn:lazulite:studio:draft"><body><p xml:id="line" begin="0" end="2"><span studio:id="a" begin="0.6" end="0.8">a</span><span studio:id="b" begin="0.8" end="1.2">b</span></p></body></tt>')
    if local:snapshot['editing']['skippedAlignmentLineIds']=['line']
    if local == 'row': snapshot['lyrics']['draftTtml'] = snapshot['lyrics']['draftTtml'].replace('begin="0" end="2"','begin="0.4" end="1.6"')
    manual = audio_source == 'original' and crop
    if manual: snapshot['acoustics'] = {'analysisId':None,'segments':[{'id':'manual','beginMs':500,'endMs':1500}]}
    revision=RevisionStore(db,tmp_path/'projects').create('p',snapshot,revision)['id']
    calls=[]
    class CountSeparator(Separator):
        def separate(self,audio):calls.append('separate');return super().separate(audio)
    monkeypatch.setattr(separation,'DemucsSeparator',lambda config:CountSeparator())
    monkeypatch.setattr(backend,'open_backend',lambda path,device:AcousticBackend(None))
    captured=[];original=run.compute_acoustics
    def align(prepared,*args,**kwargs):
        captured.append([(s.core_start,s.core_end) for s in prepared.segments])
        return original(prepared,*args,**kwargs)
    monkeypatch.setattr(run,'compute_acoustics',align)
    with db.connect() as c:asset=c.execute("SELECT source_asset_id FROM projects WHERE id='p'").fetchone()[0]
    params={'revision':revision,'asset_id':asset,'_model':model_snapshot(tmp_path/'models/model'),'convert_particles':False,'normalize_input':True,'strip_tone_digits':False,'smart_extend_applied':False,'use_hints':False,'line_blank':False,'rest_blank':False,'rest_token':False,'audio_source':audio_source,'crop_vocals':crop,'scope_ids':['a','b'] if local else None,'scope_envelope_ids':['line'] if local=='row' else None}
    result=run_alignment({'database':str(db.path),'root':str(tmp_path/'projects'),'project_id':'p','params':params,'asset_path':str(tmp_path/'projects/p/source/original'),'job_id':'matrix'},lambda *args:None,lambda:False)
    assert len(calls)==(0 if audio_source=='original' else 1)
    assert result['selection']==params['scope_ids']
    assert len(result['scope'])==2
    assert captured[0]
    lower,upper=(.4,1.6) if local=='row' else (.6,1.2) if local else (0,2)
    if local:assert all(lower<=a<b<=upper for a,b in captured[0])
    if manual:assert captured==[[(max(.5,lower),min(1.5,upper))]]
    if not crop:assert captured==[[(lower,upper)]]
    # Every model result is in original media coordinates, even after native cutting.
    if local:
        for unit in result['alignment']['units']:
            for point in unit['proposed_timing'].values():
                if point is not None:assert lower<=point['time']<=upper


@pytest.mark.parametrize('role,expected', [('main','lead'),('background','back')])
def test_role_projection_uses_full_audio_for_untimed_rows(tmp_path, monkeypatch, role, expected):
    from lazulite.alignment.japanese import backend, run
    from server.alignment_models import model_snapshot
    from server.project_document import initial_project
    _,db,revision=prepare(tmp_path,monkeypatch)
    snapshot=initial_project('<tt xmlns="http://www.w3.org/ns/ttml" xmlns:studio="urn:lazulite:studio:draft" xmlns:ttm="http://www.w3.org/ns/ttml#metadata"><body><p xml:id="lead"><span studio:id="a">a</span><span studio:id="back" ttm:role="x-bg"><span studio:id="b">(b)</span></span></p></body></tt>')
    revision=RevisionStore(db,tmp_path/'projects').create('p',snapshot,revision)['id']
    monkeypatch.setattr(backend,'open_backend',lambda path,device:AcousticBackend(None))
    captured=[]; original=run.compute_acoustics
    def compute(prepared,*args,**kwargs):
        captured.append([(s.core_start,s.core_end) for s in prepared.segments])
        return original(prepared,*args,**kwargs)
    monkeypatch.setattr(run,'compute_acoustics',compute)
    with db.connect() as c: asset=c.execute("SELECT source_asset_id FROM projects WHERE id='p'").fetchone()[0]
    params={'revision':revision,'asset_id':asset,'_model':model_snapshot(tmp_path/'models/model'),'convert_particles':False,'normalize_input':True,'strip_tone_digits':False,'smart_extend_applied':False,'use_hints':False,'line_blank':False,'rest_blank':False,'rest_token':False,'audio_source':'original','crop_vocals':False,'scope_ids':None,'line_role':role}
    result=run_alignment({'database':str(db.path),'root':str(tmp_path/'projects'),'project_id':'p','params':params,'asset_path':str(tmp_path/'projects/p/source/original'),'job_id':'role'},lambda *args:None,lambda:False)
    assert captured == [[(0,2)]]
    assert result['selection'] is None and result['line_role'] == role
    assert {item['line_id'] for item in result['scope']} == {expected}


def test_fusion_reuses_vocals_and_runs_every_model_once(tmp_path, monkeypatch):
    from lazulite.audio import separation
    from lazulite.alignment.japanese import backend
    from server.alignment_models import AlignmentModels
    from server.tests.test_alignment_models import model

    _, db, revision = prepare(tmp_path, monkeypatch)
    for name in ('b', 'a', 'c'):
        model(tmp_path/'models', name)
    models = AlignmentModels()
    ids = [m['id'] for m in models.scan()['items']]
    opts = dict(revision=revision, smart_extend='auto', normalize_input=True, convert_particles=False,
                strip_tone_digits=False, scope_ids=None, line_role='all')
    token, _ = models.preview(ids, opts)
    params = dict(**opts, model_preview=token, use_hints=False, line_blank=False, rest_blank=False,
                  rest_token=False, clear_unmatched=False, merge_short_gaps=False, gap_threshold_ms=500)
    root = tmp_path/'projects'
    runner = AlignmentRunner(db, root, models)
    with pytest.raises(ValueError, match='重新预览|分离人声'):
        runner.validate('p', dict(params, audio_source='original'))
    runner.validate('p', params)
    calls = []
    def separate(config):
        calls.append(config)
        return Separator()
    monkeypatch.setattr(separation, 'DemucsSeparator', separate)
    monkeypatch.setattr(backend, 'open_backend', lambda path,device: AcousticBackend(None))
    AcousticBackend.calls = AcousticBackend.closes = 0
    request = dict(database=str(db.path), root=str(root), project_id='p', params=params,
                   asset_path=str(root/'p/source/original'), job_id='fusion')
    result = run_alignment(request, lambda *args:None, lambda:False)
    assert len(calls) == 1
    assert AcousticBackend.calls == AcousticBackend.closes == 4
    assert result['fusion_models'] == ids
    assert [m['name'] for m in result['fusion_members']] == ['a','b','c','model']
    assert result['object_timings']['w']['start']['source'] == 'fusion'


def test_uncropped_fusion_uses_manual_segments_only_for_interpolation(tmp_path, monkeypatch):
    from lazulite.audio import separation
    from lazulite.alignment.japanese import backend
    from server import alignment_postprocessing
    from server.alignment_models import AlignmentModels
    from server.tests.test_alignment_models import model

    _, db, revision = prepare(tmp_path, monkeypatch)
    root = tmp_path/'projects'
    model(tmp_path/'models', 'second')
    models = AlignmentModels()
    runner = AlignmentRunner(db, root, models)
    snapshot, _ = runner.snapshot('p', revision)
    snapshot['lyrics']['draftTtml'] = snapshot['lyrics']['draftTtml'].replace(
        'あlove漢字', 'あ</span><span studio:id="b" studio:null="begin end">い</span>'
        '<span studio:id="c" studio:null="begin end">う')
    revision = RevisionStore(db, root).create('p', snapshot, revision)['id']
    monkeypatch.setattr(separation, 'DemucsSeparator', lambda config: Separator())
    monkeypatch.setattr(backend, 'open_backend', lambda path, device: AcousticBackend(None))

    def predict(*args, segments, **kwargs):
        assert len(segments) == 1 and segments[0].core_start == 0
        return {'w': {'start': {'time': 0.05}, 'end': {'time': 0.2}},
                'c': {'start': {'time': 1.5}, 'end': {'time': 1.6}}}

    monkeypatch.setattr(alignment_postprocessing, 'object_timings', predict)

    def align(revision):
        opts = dict(revision=revision, smart_extend='auto', normalize_input=True, convert_particles=False,
                    strip_tone_digits=False, scope_ids=None, line_role='all', crop_vocals=False)
        token, _ = models.preview([m['id'] for m in models.scan()['items']], opts)
        params = dict(**opts, model_preview=token, use_hints=False, line_blank=False,
                      rest_blank=False, rest_token=False, clear_unmatched=False, merge_short_gaps=False,
                      gap_threshold_ms=500)
        runner.validate('p', params)
        request = dict(database=str(db.path), root=str(root), project_id='p', params=params,
                       asset_path=str(root/'p/source/original'), job_id=revision)
        return run_alignment(request, lambda *args:None, lambda:False)

    snapshot['acoustics'] = align(revision)['acoustics']
    snapshot['acoustics']['segments'] = [
        {'id':'first','beginMs':100,'endMs':350}, {'id':'last','beginMs':1500,'endMs':1600}]
    result = align(RevisionStore(db, root).create('p', snapshot, revision)['id'])
    timings = result['object_timings']
    assert timings['w']['start']['time'] == 0.05
    assert (timings['b']['start']['time'], timings['b']['end']['time']) == (0.2, 0.35)


def test_same_named_native_members_keep_distinct_votes_and_match_single_recommendation(tmp_path,monkeypatch):
    import copy
    from lazulite.audio import separation
    from lazulite.alignment.japanese import backend
    from server import alignment_postprocessing,alignment_fusion
    from server.alignment_models import AlignmentModels
    from server.tests.test_alignment_models import karatimer
    _,db,revision=prepare(tmp_path,monkeypatch)
    karatimer(tmp_path/'models','left')
    karatimer(tmp_path/'models','right')
    models=AlignmentModels();catalog=models.scan()
    ids=[m['id'] for m in catalog['items'] if m['type']=='karatimer-romajiasr']
    assert len(ids)==2 and len({models.select(i)['name'] for i in ids})==1
    monkeypatch.setattr(separation,'DemucsSeparator',lambda config:Separator())
    current=[];candidates={}
    def open_backend(path,device):
        current[:]=[str(path)]
        return AcousticBackend(None)
    monkeypatch.setattr(backend,'open_backend',open_backend)
    original=alignment_postprocessing.object_timings
    def timings(*args,**kwargs):
        assert not args[3] # Native readers always disable the external extension pass.
        result=original(*args,**kwargs)
        candidates[current[0]]=copy.deepcopy(result)
        return result
    monkeypatch.setattr(alignment_postprocessing,'object_timings',timings)
    combined=[];combine=alignment_fusion.combine
    def capture(*args,**kwargs):
        combined.append(copy.deepcopy(args[2]))
        return combine(*args,**kwargs)
    monkeypatch.setattr(alignment_fusion,'combine',capture)
    root=tmp_path/'projects';runner=AlignmentRunner(db,root,models)
    def run(identity,jid,mode='auto'):
        opts=dict(revision=revision,smart_extend=mode,normalize_input=True,convert_particles=False,strip_tone_digits=False,scope_ids=None,line_role='all')
        token,_=models.preview(identity,opts)
        params=dict(**opts,model_preview=token,use_hints=False,line_blank=False,rest_blank=False,rest_token=False,clear_unmatched=False,merge_short_gaps=False,gap_threshold_ms=500)
        runner.validate('p',params)
        return run_alignment(dict(database=str(db.path),root=str(root),project_id='p',params=params,asset_path=str(root/'p/source/original'),job_id=jid),lambda *args:None,lambda:False)
    result=run(ids,'fusion')
    assert result['fusion_models']==ids and set(combined[0])==set(ids)
    assert len(result['fusion_members'])==2
    assert len({m['label'] for m in result['fusion_members']})==2
    for index,identity in enumerate(ids):
        candidate=combined[0][identity]
        single=run(identity,'single'+str(index),mode='on')
        assert single['object_timings']==candidate
        assert not single['smart_extend']['applied']


def test_fusion_keeps_per_member_strip_tone_digits_and_does_not_leak_smart_extend(tmp_path, monkeypatch):
    import json
    from lazulite.audio import separation
    from lazulite.alignment.japanese import backend, run as jp_run
    from server import alignment as alignment_mod
    from server.alignment_models import AlignmentModels
    from server.pitch import cache_directory
    from server.tests.test_alignment_models import karatimer

    _, db, revision = prepare(tmp_path, monkeypatch)
    karatimer(tmp_path / 'models', 'Karatimer-RomajiASR-v2.2.1')
    models = AlignmentModels()
    catalog = models.scan()
    ids = [m['id'] for m in catalog['items']]
    assert len(ids) == 2

    snapshot, _ = AlignmentRunner(db, tmp_path / 'projects').snapshot('p', revision)
    snapshot['lyrics']['draftTtml'] = (
        '<tt xmlns="http://www.w3.org/ns/ttml" xmlns:studio="urn:lazulite:studio:draft">'
        '<body><p xml:id="l" studio:null="begin end">'
        '<span studio:id="w" studio:null="begin end">あ</span>'
        '<span studio:id="w2" studio:null="begin end">a1</span></p></body></tt>'
    )
    revision = RevisionStore(db, tmp_path / 'projects').create('p', snapshot, revision)['id']

    opts = dict(revision=revision, smart_extend='auto', normalize_input=True, convert_particles=False,
                strip_tone_digits=True, scope_ids=None, line_role='all')
    token, _ = models.preview(ids, opts)
    params = dict(**opts, model_preview=token, use_hints=False, line_blank=False, rest_blank=False,
                  rest_token=False, clear_unmatched=False, merge_short_gaps=False, gap_threshold_ms=500)
    root = tmp_path / 'projects'
    runner = AlignmentRunner(db, root, models)
    runner.validate('p', params)
    assert params['strip_tone_digits'] is True

    monkeypatch.setattr(separation, 'DemucsSeparator', lambda config: Separator())
    monkeypatch.setattr(backend, 'open_backend', lambda path, device: AcousticBackend(None))

    seen = []
    orig_proj = alignment_mod.build_alignment_projection
    def capture_proj(*args, model=None, strip_tone_digits=False, **kwargs):
        out = orig_proj(*args, model=model, strip_tone_digits=strip_tone_digits, **kwargs)
        seen.append(('proj', model['type'], strip_tone_digits, [i['model_text'] for i in out['summary']['inputs']]))
        return out
    monkeypatch.setattr(alignment_mod, 'build_alignment_projection', capture_proj)

    orig_decode = jp_run.decode_japanese
    def capture_decode(acoustic, req, *, config, **kwargs):
        seen.append(('decode', config.strip_tone_digits, [u.reading for l in req.lines for u in l.units]))
        return orig_decode(acoustic, req, config=config, **kwargs)
    monkeypatch.setattr(jp_run, 'decode_japanese', capture_decode)

    # First run with no cached pitch: smart_extend fallback_reason must not leak to Karatimer member.
    res_fallback = run_alignment(
        dict(database=str(db.path), root=str(root), project_id='p', params=params,
             asset_path=str(root / 'p/source/original'), job_id='fusion-tone-fallback'),
        lambda *args: None, lambda: False,
    )
    assert res_fallback['smart_extend']['applied'] is True
    assert res_fallback['smart_extend']['fallback_reason'] == 'pitch_not_available'

    # Both members ran in reverse order (mms-fa first, then karatimer primary).
    proj_calls = [item for item in seen if item[0] == 'proj']
    decode_calls = [item for item in seen if item[0] == 'decode']
    assert any(kind == 'torchaudio-mms-fa' and flag is True and texts == ['a', 'a'] for _, kind, flag, texts in proj_calls)
    assert any(kind == 'karatimer-romajiasr' and flag is False for _, kind, flag, _ in proj_calls)
    assert [flag for _, flag, _ in decode_calls] == [True, False]

    by_type = {m['type']: m for m in res_fallback['fusion_members']}
    assert by_type['torchaudio-mms-fa']['smart_extend']['applied'] is True
    assert by_type['torchaudio-mms-fa']['smart_extend']['fallback_reason'] == 'pitch_not_available'
    assert by_type['karatimer-romajiasr']['smart_extend']['applied'] is False
    assert by_type['karatimer-romajiasr']['smart_extend']['source'] == 'off'
    assert by_type['karatimer-romajiasr']['smart_extend']['pitch_job_id'] is None
    assert by_type['karatimer-romajiasr']['smart_extend']['pitch_model_id'] is None
    assert by_type['karatimer-romajiasr']['smart_extend']['fallback_reason'] is None

    # Seed cached pitch and run again: pitch_job_id / pitch_model_id must not leak to Karatimer member.
    rid = res_fallback['vocal_result_id']
    with db.connect() as conn:
        asset = conn.execute("SELECT source_asset_id FROM projects WHERE id='p'").fetchone()[0]
    with db.transaction() as conn:
        conn.execute("INSERT INTO jobs(id,project_id,kind,status,request_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
                     ('pitch-cache', 'p', 'pitch', 'succeeded', json.dumps({'vocal_result_id': rid}), 'now', 'now'))
    pitch_path = cache_directory(db, 'p') / 'pitch-cache.json'
    pitch_path.parent.mkdir(parents=True, exist_ok=True)
    pitch_path.write_text(json.dumps({
        'job_id': 'pitch-cache', 'model_id': 'GAME-1.0-small',
        'notes': [{'onset_ms': 600, 'offset_ms': 1000, 'pitch': 60}],
        'binding': {'project_id': 'p', 'asset_id': asset, 'vocal_result_id': rid},
    }))
    snapshot['acoustics'] = res_fallback['acoustics']
    revision = RevisionStore(db, root).create('p', snapshot, revision)['id']
    opts['revision'] = revision
    token, _ = models.preview(ids, opts)
    params = dict(**opts, model_preview=token, use_hints=False, line_blank=False, rest_blank=False,
                  rest_token=False, clear_unmatched=False, merge_short_gaps=False, gap_threshold_ms=500)
    runner.validate('p', params)
    res_pitch = run_alignment(
        dict(database=str(db.path), root=str(root), project_id='p', params=params,
             asset_path=str(root / 'p/source/original'), job_id='fusion-tone-pitch'),
        lambda *args: None, lambda: False,
    )
    by_type = {m['type']: m for m in res_pitch['fusion_members']}
    assert by_type['torchaudio-mms-fa']['smart_extend']['applied'] is True
    assert by_type['torchaudio-mms-fa']['smart_extend']['pitch_job_id'] == 'pitch-cache'
    assert by_type['torchaudio-mms-fa']['smart_extend']['pitch_model_id'] == 'GAME-1.0-small'
    assert by_type['karatimer-romajiasr']['smart_extend']['applied'] is False
    assert by_type['karatimer-romajiasr']['smart_extend']['source'] == 'off'
    assert by_type['karatimer-romajiasr']['smart_extend']['pitch_job_id'] is None
    assert by_type['karatimer-romajiasr']['smart_extend']['pitch_model_id'] is None
    assert by_type['karatimer-romajiasr']['smart_extend']['fallback_reason'] is None
