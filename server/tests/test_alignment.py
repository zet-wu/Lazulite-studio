import os,time
from server.tests.test_vocals import setup
from server.project_document import initial_project
from server.revisions import RevisionStore


def prepare(tmp_path,monkeypatch):
 from server import worker_process,alignment
 monkeypatch.setattr(alignment,'alignment_unavailable',lambda:None)
 original=worker_process.subprocess.Popen
 def spawn(args,**kwargs):
  if args[-1]=='server.alignment_worker':args=[*args[:-1],'server.tests.alignment_worker_fixture']
  return original(args,**kwargs)
 monkeypatch.setattr(worker_process.subprocess,'Popen',spawn)
 from server.tests.test_alignment_models import model
 models=tmp_path/'models';model(models)
 monkeypatch.setenv('STUDIO_ALIGNMENT_MODELS_DIR',str(models))
 vocal=tmp_path/'vocal-models'/'demucs';vocal.mkdir(parents=True)
 (vocal/'htdemucs.yaml').write_text('models: [test]')
 (vocal/'test-weights.th').write_bytes(b'fixture-weights')
 monkeypatch.setenv('STUDIO_VOCAL_MODELS_DIR',str(vocal.parent))
 client,db=setup(tmp_path,factory=None)
 with db.connect() as c:row=c.execute("SELECT current_revision FROM projects WHERE id='p'").fetchone()
 snapshot=initial_project('<tt xmlns="http://www.w3.org/ns/ttml" xmlns:studio="urn:lazulite:studio:draft"><body><p xml:id="l" studio:null="begin end"><span studio:id="w" studio:null="begin end">あlove漢字</span></p></body></tt>')
 revision=RevisionStore(db,tmp_path/'projects').create('p',snapshot,row[0])['id']
 return client,db,revision


def test_preview_launch_isolation_idempotency_and_audio_mutex(tmp_path,monkeypatch):
 client,db,revision=prepare(tmp_path,monkeypatch)
 with client:
  preview=client.get('/api/v1/projects/p/alignment-preview',params={'revision':revision,'model':client.get('/api/v1/alignment-models').json()['items'][0]['id']}).json()
  assert preview['unknown_count']==0 and preview['hint_count']==0 and preview['emitting_count']==2
  headers={'origin':'http://studio','idempotency-key':'launch'};body={'params':{'revision':revision,**input_options(client,revision),'smart_extend':'auto','use_hints':False,'line_blank':False,'rest_blank':False,'rest_token':False,'clear_unmatched':False,'merge_short_gaps':False,'gap_threshold_ms':500}}
  first=client.post('/api/v1/projects/p/jobs/alignment',json=body,headers=headers)
  assert first.status_code==202,first.text
  jid=first.json()['id']
  assert client.post('/api/v1/projects/p/jobs/alignment',json=body,headers=headers).json()['id']==jid
  asset=client.get('/api/v1/projects/p').json()['asset']['id']
  assert client.post('/api/v1/projects/p/jobs/vocal',json={'params':{'asset_id':asset}},headers={'origin':'http://studio'}).status_code==409
  start=time.monotonic();assert client.get('/api/v1/session').status_code==200;assert time.monotonic()-start<.5
  assert wait(client,jid)['status']=='succeeded'
  result=client.get(f'/api/v1/jobs/{jid}/result').json()
  assert result['binding']['revision']==revision and result['engine']['worker_pid']!=os.getpid()
  assert client.get('/api/v1/projects/p/document').json()['revision']==revision
  assert client.post('/api/v1/projects/p/jobs/alignment',json={'params':{'revision':revision,**input_options(client,revision),'smart_extend':'auto','use_hints':False,'line_blank':False,'rest_blank':False,'rest_token':False,'clear_unmatched':False,'merge_short_gaps':False,'gap_threshold_ms':500,'model_path':'/tmp/evil'}},headers={'origin':'http://studio'}).status_code==422


def test_cancellation_does_not_publish(tmp_path,monkeypatch):
 client,db,revision=prepare(tmp_path,monkeypatch)
 with client:
  headers={'origin':'http://studio'}
  jid=client.post('/api/v1/projects/p/jobs/alignment',json={'params':{'revision':revision,**input_options(client,revision,use_hints=True),'smart_extend':'auto','use_hints':True,'line_blank':False,'rest_blank':False,'rest_token':False,'clear_unmatched':False,'merge_short_gaps':False,'gap_threshold_ms':500}},headers=headers).json()['id']
  client.post(f'/api/v1/jobs/{jid}/cancel',headers=headers)
  assert wait(client,jid)['status']=='cancelled'
  assert client.get(f'/api/v1/jobs/{jid}/result').status_code==409
  assert client.get('/api/v1/projects/p/document').json()['revision']==revision
  assert client.get('/api/v1/projects/p/alignment-preview',params={'revision':'stale','model':'stale'}).status_code==409


def test_cost_options_are_snapshotted_and_strict(tmp_path,monkeypatch):
 client,db,revision=prepare(tmp_path,monkeypatch)
 with client:
  params={'revision':revision,**input_options(client,revision,line_blank=True,rest_token=True),'smart_extend':'auto','use_hints':False,'clear_unmatched':False,'merge_short_gaps':False,'gap_threshold_ms':500,'line_blank':True,'rest_blank':False,'rest_token':True}
  reply=client.post('/api/v1/projects/p/jobs/alignment',json={'params':params},headers={'origin':'http://studio'})
  assert reply.status_code==202,reply.text
  jid=reply.json()['id'];assert wait(client,jid)['status']=='succeeded'
  actual=client.get(f'/api/v1/jobs/{jid}/result').json()['engine']['params']
  assert all(actual[k]==v for k,v in params.items())
  for value in (0,1,'true',None):
   params['rest_token']=value
   assert client.post('/api/v1/projects/p/jobs/alignment',json={'params':params},headers={'origin':'http://studio'}).status_code==422


def test_gap_policy_validation_and_job_snapshot(tmp_path,monkeypatch):
 client,db,revision=prepare(tmp_path,monkeypatch)
 base={'revision':revision,**input_options(client,revision),'smart_extend':'auto','use_hints':False,'line_blank':False,'rest_blank':False,'rest_token':False,'clear_unmatched':False,'merge_short_gaps':True,'gap_threshold_ms':499}
 with client:
  for field,values in [('gap_threshold_ms',[None,True,False,0,-1,1.5,'500',9007199254740992]),('merge_short_gaps',[None,0,1,'true']),('smart_extend',[None,0,1,'true'])]:
   for value in values:
    response=client.post('/api/v1/projects/p/jobs/alignment',json={'params':{**base,field:value}},headers={'origin':'http://studio'})
    assert response.status_code==422,response.text
  for enabled,threshold in [(True,499),(False,123)]:
   response=client.post('/api/v1/projects/p/jobs/alignment',json={'params':{**base,'merge_short_gaps':enabled,'gap_threshold_ms':threshold}},headers={'origin':'http://studio'})
   assert response.status_code==202,response.text
   jid=response.json()['id'];assert wait(client,jid)['status']=='succeeded'
   params=client.get(f'/api/v1/jobs/{jid}/result').json()['engine']['params']
   assert params['merge_short_gaps'] is enabled
   assert params['gap_threshold_ms']==(threshold if enabled else 500)


def input_options(client,revision,**candidate):
 model=client.get('/api/v1/alignment-models').json()['items'][0]['id']
 preview=client.get('/api/v1/projects/p/alignment-preview',params={'revision':revision,'model':model,**candidate}).json()
 return {'model_preview':preview['model_preview'],'convert_particles':True,'normalize_input':True,'strip_tone_digits':False}


def test_stale_revision_reports_recovery_and_refreshed_preview_can_launch(tmp_path,monkeypatch):
 client,db,revision=prepare(tmp_path,monkeypatch)
 with client:
  options=input_options(client,revision)
  document=client.get('/api/v1/projects/p/document').json()['document']
  current=RevisionStore(db,tmp_path/'projects').create('p',document,revision)['id']
  params={'revision':revision,**options,'smart_extend':'auto','use_hints':False,'line_blank':False,'rest_blank':False,'rest_token':False,'clear_unmatched':False,'merge_short_gaps':False,'gap_threshold_ms':500}
  model=client.get('/api/v1/alignment-models').json()['items'][0]['id']
  replies=[client.get('/api/v1/projects/p/alignment-preview',params={'revision':revision,'model':model}),
           client.post('/api/v1/projects/p/jobs/alignment',json={'params':params},headers={'origin':'http://studio'})]
  for reply in replies:
   assert reply.status_code==409,reply.text
   detail=reply.json()
   assert detail['code']=='alignment_revision_mismatch' and detail['retryable'] is False
   assert detail['reason']=='revision_mismatch' and detail['current_revision']==current
   assert detail['params']=={'expected_revision':revision,'current_revision':current,'next_action':'reload_project_and_preview_alignment'}
   assert 'preview_alignment' in detail['message']
  assert client.get('/api/v1/projects/p/jobs').json()['items']==[]
  params.update(revision=current,**input_options(client,current))
  launched=client.post('/api/v1/projects/p/jobs/alignment',json={'params':params},headers={'origin':'http://studio'})
  assert launched.status_code==202,launched.text
  assert wait(client,launched.json()['id'])['status']=='succeeded'


def wait(client,job):
 deadline=time.monotonic()+20
 while time.monotonic()<deadline:
  value=client.get('/api/v1/jobs/'+job).json()
  if value['status'] in {'succeeded','failed','cancelled'}:return value
  time.sleep(.05)
 raise AssertionError('alignment worker did not finish')


def test_cpu_retry_uses_original_snapshot_after_catalog_switch(tmp_path,monkeypatch):
 import json
 from server.tests.test_alignment_models import model
 client,db,revision=prepare(tmp_path,monkeypatch)
 with client:
  params={'revision':revision,**input_options(client,revision),'smart_extend':'auto','use_hints':False,'line_blank':False,'rest_blank':False,'rest_token':False,'clear_unmatched':False,'merge_short_gaps':False,'gap_threshold_ms':500}
  headers={'origin':'http://studio','idempotency-key':'initial'}
  response=client.post('/api/v1/projects/p/jobs/alignment',json={'params':params},headers=headers)
  assert response.status_code==202,response.text
  assert '_model' not in response.json()['request']
  jid=response.json()['id'];assert wait(client,jid)['status']=='succeeded'
  with db.transaction() as c:
   original=json.loads(c.execute('SELECT request_json FROM jobs WHERE id=?',(jid,)).fetchone()[0])
   c.execute('UPDATE jobs SET status=?,error_json=? WHERE id=?',('failed',json.dumps({'cpu_retry':True}),jid))
  alternate=tmp_path/'alternate';model(alternate)
  monkeypatch.setenv('STUDIO_ALIGNMENT_MODELS_DIR',str(alternate))
  client.get('/api/v1/alignment-models',params={'refresh':True})
  from server.alignment_models import AlignmentModels
  monkeypatch.setattr(AlignmentModels,'capture',lambda *a:(_ for _ in ()).throw(AssertionError('lost response must reuse the durable snapshot')))
  again=client.post('/api/v1/projects/p/jobs/alignment',json={'params':params},headers=headers)
  assert again.status_code==202 and again.json()['id']==jid
  reply=client.post(f'/api/v1/jobs/{jid}/retry-cpu',json={'revision':revision},headers={**headers,'idempotency-key':'cpu'})
  assert reply.status_code==202,reply.text
  retry=reply.json()['id'];assert wait(client,retry)['status']=='succeeded'
  with db.connect() as c:
   actual=json.loads(c.execute('SELECT request_json FROM jobs WHERE id=?',(retry,)).fetchone()[0])
  assert actual['_model']==original['_model'] and actual['normalize_input'] is True
  (tmp_path/'models/model/model.pt').write_bytes(b'changed')
  assert client.post(f'/api/v1/jobs/{jid}/retry-cpu',json={'revision':revision},headers=headers).status_code==409
  assert client.post('/api/v1/projects/p/jobs/alignment',json={'params':params},headers=headers).status_code==409


def test_local_preview_binding_and_original_without_separation(tmp_path,monkeypatch):
 client,db,revision=prepare(tmp_path,monkeypatch)
 snapshot=initial_project('<tt xmlns="http://www.w3.org/ns/ttml" xmlns:studio="urn:lazulite:studio:draft"><body><p xml:id="l" begin="0" end="2"><span studio:id="a" begin="0.5" end="1">a</span><span studio:id="b" begin="1" end="1.5">b</span></p></body></tt>')
 snapshot['editing']['skippedAlignmentLineIds']=['l']
 revision=RevisionStore(db,tmp_path/'projects').create('p',snapshot,revision)['id']
 with client:
  model=client.get('/api/v1/alignment-models').json()['items'][0]['id']
  preview=client.get('/api/v1/projects/p/alignment-preview',params={'revision':revision,'model':model,'scope_ids':['a','b'],'audio_source':'original','crop_vocals':False})
  assert preview.status_code==200,preview.text
  assert preview.json()['line_count']==1 and preview.json()['skipped_count']==0
  params={'revision':revision,'model_preview':preview.json()['model_preview'],'convert_particles':True,'normalize_input':True,'strip_tone_digits':False,'smart_extend':'auto','use_hints':False,'line_blank':False,'rest_blank':False,'rest_token':False,'clear_unmatched':False,'merge_short_gaps':False,'gap_threshold_ms':500,'audio_source':'original','crop_vocals':False,'scope_ids':['a','b']}
  headers={'origin':'http://studio'}
  wrong={**params,'scope_ids':['a','missing']}
  assert client.post('/api/v1/projects/p/jobs/alignment',json={'params':wrong},headers=headers).status_code==422
  # Changing the envelope invalidates the candidate preview.
  params['scope_envelope_ids']=['l']
  assert client.post('/api/v1/projects/p/jobs/alignment',json={'params':params},headers=headers).status_code==422
  params['model_preview']=client.get('/api/v1/projects/p/alignment-preview',params={'revision':revision,'model':model,'scope_ids':['a','b'],'scope_envelope_ids':['l'],'audio_source':'original','crop_vocals':False}).json()['model_preview']
  invalid={**params,'scope_envelope_ids':['unrelated']}
  assert client.post('/api/v1/projects/p/jobs/alignment',json={'params':invalid},headers=headers).status_code==422
  started=client.post('/api/v1/projects/p/jobs/alignment',json={'params':params},headers=headers)
  assert started.status_code==202,started.text
  assert started.json()['request']['scope_envelope_ids']==['l']
  jid=started.json()['id'];assert 'vocal' not in started.json()['request']['devices']
  assert wait(client,jid)['status']=='succeeded'
  result=client.get(f'/api/v1/jobs/{jid}/result').json()
  assert result['selection']==['a','b'] and {s['object_id'] for s in result['scope']}=={'a','b'}
  assert client.get('/api/v1/projects/p/document').json()['revision']==revision


def test_cpu_retry_requests_a_new_preview_for_previous_alignment_input(tmp_path):
    import json
    client, db = setup(tmp_path)
    with client:
        revision = client.get('/api/v1/projects/p/document').json()['revision']
        with db.transaction() as connection:
            connection.execute(
                "INSERT INTO jobs (id,project_id,kind,status,request_json,error_json,created_at,updated_at) "
                "VALUES ('legacy','p','alignment','failed',?,?,'0','0')",
                (json.dumps({'asset_id':'p','revision':revision,'latin_normalize':True,'smart_extend':False}),
                 json.dumps({'cpu_retry':True})),
            )
        reply = client.post('/api/v1/jobs/legacy/retry-cpu', json={'revision':revision}, headers={'origin':'http://studio'})
        assert reply.status_code == 409
        assert reply.json()['code'] == 'alignment_input_version_changed'
        assert len(client.get('/api/v1/projects/p/jobs').json()['items']) == 1


def test_whole_song_role_filter_and_single_leaf_local_contract(tmp_path, monkeypatch):
 client,db,revision=prepare(tmp_path,monkeypatch)
 with client:
  snapshot = initial_project('''<tt xmlns="http://www.w3.org/ns/ttml" xmlns:studio="urn:lazulite:studio:draft" xmlns:ttm="http://www.w3.org/ns/ttml#metadata"><body><p xml:id="main"><span studio:id="lead">あ</span><span studio:id="bg" ttm:role="x-bg" begin="0.1" end="1.2"><span studio:id="attack">(Attack)</span></span></p></body></tt>''')
  revision=RevisionStore(db,tmp_path/'projects').create('p',snapshot,revision)['id']
  model=client.get('/api/v1/alignment-models').json()['items'][0]['id']
  original=client.get('/api/v1/projects/p/document').json()
  headers={'origin':'http://studio'}
  for role,expected in [('main','main'),('background','bg')]:
   preview=client.get('/api/v1/projects/p/alignment-preview',params={'revision':revision,'model':model,'line_role':role,'audio_source':'original','crop_vocals':False})
   assert preview.status_code == 200,preview.text
   assert preview.json()['line_count'] == 1
   params={'revision':revision,'model_preview':preview.json()['model_preview'],'line_role':role,'convert_particles':True,'normalize_input':True,'strip_tone_digits':False,'smart_extend':'auto','use_hints':False,'line_blank':False,'rest_blank':False,'rest_token':False,'clear_unmatched':True,'merge_short_gaps':False,'gap_threshold_ms':500,'audio_source':'original','crop_vocals':False}
   # A token previewed for one role cannot be submitted for another role.
   mismatch=client.post('/api/v1/projects/p/jobs/alignment',json={'params':{**params,'line_role':'all'}},headers=headers)
   assert mismatch.status_code == 422,mismatch.text
   submitted=client.post('/api/v1/projects/p/jobs/alignment',json={'params':params},headers=headers)
   assert submitted.status_code == 202,submitted.text
   jid=submitted.json()['id']; assert wait(client,jid)['status'] == 'succeeded'
   result=client.get(f'/api/v1/jobs/{jid}/result').json()
   assert result['line_role'] == role
   assert {item['line_id'] for item in result['scope']} == {expected}
  local=client.get('/api/v1/projects/p/alignment-preview',params={'revision':revision,'model':model,'scope_ids':['attack'],'scope_envelope_ids':['bg'],'audio_source':'original','crop_vocals':False})
  assert local.status_code == 200,local.text
  params.update(line_role='all',model_preview=local.json()['model_preview'],scope_ids=['attack'],scope_envelope_ids=['bg'])
  submitted=client.post('/api/v1/projects/p/jobs/alignment',json={'params':params},headers=headers)
  assert submitted.status_code == 202,submitted.text
  assert wait(client,submitted.json()['id'])['status'] == 'succeeded'
  invalid=client.get('/api/v1/projects/p/alignment-preview',params={'revision':revision,'model':model,'scope_ids':['lead']})
  assert invalid.status_code == 409 # Untimed selection still requires an envelope.
  assert client.get('/api/v1/projects/p/document').json() == original


def test_fusion_review_only_on_explicit_job_query(tmp_path, monkeypatch):
    from server.tests.test_alignment_models import model
    client, _, revision = prepare(tmp_path, monkeypatch)
    model(tmp_path/'models', 'second')
    with client:
        ids = [m['id'] for m in client.get('/api/v1/alignment-models').json()['items']]
        preview = client.get('/api/v1/projects/p/alignment-preview',
            params=dict(revision=revision, model='fusion', fusion_model_ids=ids))
        assert preview.status_code == 200, preview.text
        assert preview.json()['fusion_models'] == ids
        assert [m['name'] for m in preview.json()['fusion_members']] == ['model','second']
        assert [m['label'] for m in preview.json()['fusion_members']] == ['model','second']
        from server.tests.test_alignment_models import karatimer
        karatimer(tmp_path/'models','left'); karatimer(tmp_path/'models','right')
        dup_ids = [m['id'] for m in client.get('/api/v1/alignment-models', params={'refresh': True}).json()['items'] if m['type'] == 'karatimer-romajiasr']
        dup_preview = client.get('/api/v1/projects/p/alignment-preview', params=dict(revision=revision, model='fusion', fusion_model_ids=dup_ids)).json()
        assert [m['label'] for m in dup_preview['fusion_members']] == ['Karatimer RomajiASR (left)', 'Karatimer RomajiASR (right)']
        params = dict(revision=revision, normalize_input=True, strip_tone_digits=False, convert_particles=True,
            model_preview=preview.json()['model_preview'], use_hints=False, line_blank=False, rest_blank=False,
            rest_token=False, clear_unmatched=False, merge_short_gaps=False, gap_threshold_ms=500)
        launch = client.post('/api/v1/projects/p/jobs/alignment', json={'params':params}, headers={'origin':'http://studio'})
        assert launch.status_code == 202, launch.text
        jid = launch.json()['id']
        assert wait(client,jid)['status'] == 'succeeded'
        path = f'/api/v1/jobs/{jid}/result'
        assert 'fusion_review' not in client.get(path).json()
        review = client.get(path,params={'fusion_review':True}).json()
        assert review['binding']['revision'] == revision
        assert review['fusion_review'][0]['reasons'] == ['interpolated']
