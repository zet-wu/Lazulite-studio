import json
from pathlib import Path
import pytest
from server.alignment_models import AlignmentModels, check_snapshot
from server.runtime_settings import RuntimeSettings


def model(root, name='model'):
    path=root/name;path.mkdir(parents=True)
    (path/'alignment-model.json').write_text(json.dumps({'type':'torchaudio-mms-fa','weights':'model.pt'}))
    (path/'model.pt').write_bytes(b'weight placeholder: scan must not deserialize')
    return path


def test_catalog_refresh_and_frozen_snapshot(tmp_path, monkeypatch):
    root=tmp_path/'models'; selected=model(root)
    (root/'unrelated').mkdir()
    (root/'unrelated/config.json').write_text('{"model_type":"bert"}')
    broken=model(root,'broken');(broken/'model.pt').unlink()
    monkeypatch.setenv('STUDIO_ALIGNMENT_MODELS_DIR',str(root))
    catalog=AlignmentModels();items=catalog.scan()['items']
    assert len(items)==2 and items[0]['status']=='invalid'
    assert str(root) not in items[0]['reason']
    identity=items[1]['id']; options={'normalize_input':True,'strip_tone_digits':False}
    key,snapshot=catalog.preview(identity,options)
    assert catalog.scan(True)['items'][1]['id']==identity
    other=tmp_path/'other';model(other)
    monkeypatch.setenv('STUDIO_ALIGNMENT_MODELS_DIR',str(other))
    assert catalog.scan()['items'][0]['id']!=identity
    assert catalog.capture(key,options)==snapshot
    with pytest.raises(ValueError): catalog.capture(key,{**options,'strip_tone_digits':True})
    (selected/'model.pt').write_bytes(b'replaced')
    with pytest.raises(ValueError,match='改变'): check_snapshot(snapshot)
    (other/'model').rename(other/'renamed')
    assert catalog.scan(True)['items'][0]['name']=='renamed'
    monkeypatch.setenv('STUDIO_ALIGNMENT_MODELS_DIR',str(tmp_path/'missing'))
    assert catalog.scan()['error'] and not catalog.scan()['items']
    assert str(tmp_path) not in catalog.scan()['error']


def test_portable_default_and_applied_path(tmp_path):
    package=tmp_path/'包 root';package.mkdir();(package/'models').mkdir()
    settings=RuntimeSettings(package/'settings.json');catalog=AlignmentModels(settings,package)
    assert catalog.scan()['items']==[]
    custom=tmp_path/'自定义 models';model(custom)
    catalog.apply(str(custom));assert catalog.directory()==custom
    with pytest.raises(FileNotFoundError):catalog.apply(str(tmp_path/'missing'))
    assert catalog.directory()==custom
    catalog.apply(None);assert 'alignment.models_dir' not in settings.read()['values']
    moved=tmp_path/'moved';package.rename(moved)
    settings=RuntimeSettings(moved/'settings.json')
    assert AlignmentModels(settings,moved).directory()==moved/'models'
    with pytest.raises(ValueError):AlignmentModels().apply(str(custom))


def test_inaccessible_refresh_drops_the_old_list(tmp_path,monkeypatch):
 root=tmp_path/'models';model(root)
 monkeypatch.setenv('STUDIO_ALIGNMENT_MODELS_DIR',str(root))
 catalog=AlignmentModels();assert catalog.scan()['items']
 original=Path.iterdir
 def entries(path):
  if path==root:raise PermissionError('access denied')
  return original(path)
 monkeypatch.setattr(Path,'iterdir',entries)
 result=catalog.scan(True)
 assert result['error']=='PermissionError' and result['items']==[]


def test_romajiasr_mora_catalog_and_effective_options(tmp_path, monkeypatch):
    from server.alignment_models import reading_options, resolve_smart_extend
    root = tmp_path / 'models'
    model(root, 'MMS_FA')
    romaji = root / 'RomajiASR'
    romaji.mkdir()
    (romaji / 'config.json').write_text(json.dumps({
        'architectures': ['SingingHubertForCTC'], 'model_type': 'hubert',
        'conv_kernel': [10, 3, 3, 3, 3, 2, 2], 'conv_stride': [5, 2, 2, 2, 2, 2, 2],
        'vocab_size': 161, 'pad_token_id': 0,
    }))
    tokens = ['<blank>', '<unk>', 'SOS', 'EOS', 'N', 'cl', 'ka', *[f'token{i}' for i in range(154)]]
    (romaji / 'phoneme_vocab.json').write_text(json.dumps({token: i for i, token in enumerate(tokens)}))
    (romaji / 'model.safetensors').write_bytes(b'weights are not loaded by scan')
    monkeypatch.setenv('STUDIO_ALIGNMENT_MODELS_DIR', str(root))
    catalog = AlignmentModels()
    mms, item = catalog.scan()['items']
    assert mms['input_unit'] == 'char' and mms['supports_tone_digits']
    assert item['type'] == 'hubert-mora-ctc' and item['input_unit'] == 'mora_token'
    assert not item['supports_tone_digits'] and item['recommended_smart_extend']
    options = {'normalize_input': True, 'strip_tone_digits': True, 'convert_particles': True, 'smart_extend': 'auto'}
    token, snapshot = catalog.preview(item['id'], options)
    assert snapshot['special_tokens'] == ['<blank>', '<unk>', 'SOS', 'EOS']
    assert snapshot['vocabulary']['ka'] == 6
    assert reading_options(options, snapshot) == {'normalize_input': True, 'convert_particles': True, 'strip_tone_digits': False}
    native = reading_options({**options, 'normalize_input': False}, mms)
    assert native == {'normalize_input': False, 'convert_particles': False, 'strip_tone_digits': False}
    assert [resolve_smart_extend(mode, snapshot) for mode in ('auto', 'on', 'off')] == [True, True, False]
    with pytest.raises(ValueError):
        catalog.capture(token, {**options, 'smart_extend': 'off'})


def test_fusion_preview_binds_every_participant(tmp_path,monkeypatch):
    root = tmp_path/'models'
    model(root,'a')
    second = model(root,'b')
    monkeypatch.setenv('STUDIO_ALIGNMENT_MODELS_DIR',str(root))
    catalog = AlignmentModels()
    ids = [m['id'] for m in catalog.scan()['items']]
    opts = {'smart_extend':'auto'}
    with pytest.raises(ValueError):
        catalog.preview([ids[0]]*2,opts)
    token, snapshot = catalog.preview(ids,opts)
    assert catalog.preview(ids[::-1],opts)[0]==token
    assert [m['name'] for m in snapshot['members']]==['a','b']
    with pytest.raises(ValueError,match='人声'):
        catalog.capture(token,opts,vocal_result_id='other')
    (second/'model.pt').write_bytes(b'updated weights')
    with pytest.raises(ValueError,match='改变'):
        catalog.capture(token,opts)


def romajiasr_original(root, name='original'):
    path = root / name
    path.mkdir(parents=True)
    cfg = {'model_type': 'hubert', 'hidden_size': 768, 'vocab_size': 161, 'pad_token_id': 0,
           'architectures': ['SingingHubertForCTC'], 'conv_stride': [5, 2, 2, 2, 2, 2, 2], 'conv_kernel': [10, 3, 3, 3, 3, 2, 2]}
    (path / 'config.json').write_text(json.dumps(cfg))
    vocab = ['<blank>', '<unk>', 'SOS', 'EOS', 'N', 'cl', 'a'] + [f't{i}' for i in range(154)]
    (path / 'phoneme_vocab.json').write_text(json.dumps({x: i for i, x in enumerate(vocab)}))
    (path / 'model.safetensors').write_bytes(b'opaque')
    return path


def karatimer(root, name, kind='karatimer-romajiasr'):
    import gzip
    path = root/name
    path.mkdir(parents=True)
    (path/'model.safetensors').write_bytes(b'opaque')
    (path/'alignment-model.json').write_text(json.dumps({'type':kind,'version':'2.2.1','weights':'model.safetensors'}))
    with gzip.open(path/'english.tsv.gz','wt') as stream: stream.write('love\tL AH V\n')
    if kind == 'karatimer-nest':
        sustain = {
            '0.weight': [[0.0] * 36 for _ in range(24)],
            '0.bias': [0.0] * 24,
            '2.weight': [[0.0] * 24],
            '2.bias': [0.0],
        }
        (path/'sustain.json').write_text(json.dumps(sustain))
    return path


def test_default_members_use_package_identity_and_standard_directory(tmp_path, monkeypatch):
    from server.alignment_models import resolve_smart_extend
    root=tmp_path/'models'
    standard=karatimer(root,'Karatimer-RomajiASR-v2.2.1')
    karatimer(root,'copy of romaji')
    standard_nest=karatimer(root,'Karatimer-NEST-v2.2.1','karatimer-nest')
    karatimer(root,'renamed nest','karatimer-nest')
    romajiasr_original(root,'original')
    model(root,'MMS_FA')
    monkeypatch.setenv('STUDIO_ALIGNMENT_MODELS_DIR',str(root))
    models=AlignmentModels();catalog=models.scan()
    defaults=catalog['default_fusion_model_ids']
    assert [models.select(i)['type'] for i in defaults] == ['karatimer-romajiasr','karatimer-nest']
    assert models.select(defaults[0])['path'] == str(standard)
    assert models.select(defaults[1])['path'] == str(standard_nest)
    assert models.select(defaults[0])['input_resources'] == {'english': str(standard/'english.tsv.gz')}
    assert models.select(defaults[1])['input_resources'] == {'english': str(standard_nest/'english.tsv.gz'), 'sustain': str(standard_nest/'sustain.json')}
    assert models.select(defaults[0])['input_unit'] == 'syllable_phoneme'
    ready=[m for m in catalog['items'] if m['status']=='ready']
    assert len(ready)==6 and len({m['label'] for m in ready})==6
    assert models.scan(True)['default_fusion_model_ids']==defaults
    assert not any(resolve_smart_extend(mode,models.select(defaults[0])) for mode in ('auto','on','off'))
    ids=[m['id'] for m in ready]
    _,snapshot=models.preview(ids,{'smart_extend':'auto'})
    assert [m['type'] for m in snapshot['members']] == ['karatimer-romajiasr','karatimer-romajiasr','karatimer-nest','karatimer-nest','torchaudio-mms-fa','hubert-mora-ctc']
    assert models.preview(ids[::-1],{'smart_extend':'auto'})[1] == snapshot


def test_optional_models_do_not_fill_missing_defaults_and_previews_freeze_audio(tmp_path,monkeypatch):
    root=tmp_path/'models'
    romajiasr_original(root,'original')
    model(root,'MMS_FA')
    monkeypatch.setenv('STUDIO_ALIGNMENT_MODELS_DIR',str(root))
    models=AlignmentModels();catalog=models.scan()
    assert len(catalog['items'])==2 and catalog['default_fusion_model_ids']==[]
    ids=[m['id'] for m in catalog['items']]
    token,_=models.preview(ids,{'smart_extend':'auto'})
    for field,value in [('crop_vocals',False),('audio_source','original'),('use_hints',True),('rest_blank',True),('scope_envelope_ids',['row'])]:
        with pytest.raises(ValueError,match='重新预览'):
            models.capture(token,{'smart_extend':'auto',field:value})
