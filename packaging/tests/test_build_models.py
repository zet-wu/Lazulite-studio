from pathlib import Path
import hashlib
import json
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import build_models
from download_models import extract_model, install
BS_FILES = ('bs_roformer_karaoke_frazer_becruily.ckpt', 'config_karaoke_frazer_becruily.yaml')


def test_model_archives_install_and_failed_download_can_retry(tmp_path, monkeypatch):
    source = tmp_path / 'weights'
    source.write_bytes(b'original weights')
    manifest = {'schema': 1, 'demucs': {'files': [{'name': 'ignored.th'}]}}
    for family, directory in [('nextfire','NextFire-karaoke-ja-Latn'), ('mms_fa','MMS_FA'), ('bs_karaoke','bs-karaoke')]:
        manifest[family] = {'directory':directory,'source':source.as_uri(),'license':'fixture',
            'license_url':'https://example.com/license','files':[{'name':name,'size':source.stat().st_size,
            'sha256':hashlib.sha256(source.read_bytes()).hexdigest()}
            for name in (BS_FILES if family == 'bs_karaoke' else ('model.pt',))]}
        if family == 'mms_fa':
            manifest[family]['declaration'] = {'type': 'torchaudio-mms-fa', 'weights': 'model.pt'}
    config = tmp_path / 'models.json'
    config.write_text(json.dumps(manifest))
    monkeypatch.setattr(build_models, 'ROOT', tmp_path)
    cache=tmp_path/'cache';cache.mkdir()
    output=tmp_path/'output'
    source.write_bytes(b'bad download')
    with pytest.raises(ValueError):
        build_models.build(output,cache)
    assert not list(output.iterdir())
    source.write_bytes(b'original weights')
    assert len(build_models.build(output,cache)) == 3
    for spec in (v for v in manifest.values() if isinstance(v, dict) and 'directory' in v):
        name=spec['directory']
        model=extract_model(output/(name+'.zip'),tmp_path/'unpacked',name)
        for item in spec['files']:
            assert (model/item['name']).read_bytes() == b'original weights'
        assert json.loads((model/'SOURCE.json').read_text())['source']==source.as_uri()

        assert (model/'alignment-model.json').exists() == (name == 'MMS_FA')

    package = tmp_path/'package'; package.mkdir()
    spec = next(p for p in json.loads((output/'model-downloads.json').read_text())['packages'] if p['directory']=='bs-karaoke')
    spec.update(category='vocal',url=(output/'bs-karaoke.zip').as_uri())
    install(package, spec)
    assert all((package/'vocal-models/bs-karaoke'/name).is_file() for name in BS_FILES)


def test_split_keeps_heads_and_tensor_values(tmp_path):
    import torch
    from safetensors.torch import save_file, load_file
    source = tmp_path / 'all.safetensors'
    tensors = {'main.encoder.weight': torch.arange(8, dtype=torch.float32).reshape(2, 4),
               'main.voice.output.bias': torch.ones(3, dtype=torch.bfloat16),
               'main.vowel.bias': torch.zeros(8), 'letters.tokens.bias': torch.ones(32),
               'syllables.tokens.bias': torch.ones(161)}
    save_file(tensors, source)
    output = tmp_path / 'main.safetensors'
    record = build_models.split_weights(source, output, 'main')
    actual = load_file(output)
    assert record['tensor_count'] == 3
    assert set(actual) == {'encoder.weight', 'voice.output.bias', 'vowel.bias'}
    for key, value in actual.items():
        expected = tensors['main.' + key]
        assert value.dtype == expected.dtype and torch.equal(value, expected)


def test_split_and_from_source_record_upstream_attribution(tmp_path, monkeypatch):
    import zipfile
    import torch
    from safetensors.torch import save_file, load_file

    weights = tmp_path / 'karatimer.safetensors'
    save_file({
        'syllables.encoder.weight': torch.arange(4, dtype=torch.float32),
        'main.encoder.weight': torch.ones(4, dtype=torch.float32),
    }, weights)

    cfg_bytes = b'{"vocab_size": 10}\n'
    vocab_bytes = b'{"a": 1}\n'
    romaji_zip = tmp_path / 'model_safetensors.zip'
    with zipfile.ZipFile(romaji_zip, 'w') as zf:
        zf.writestr('config.json', cfg_bytes)
        zf.writestr('phoneme_vocab.json', vocab_bytes)

    manifest = {
        'schema': 1,
        'sources': {
            'karatimer_v2': {
                'source': 'https://github.com/Jerry-at-GH/karatimer',
                'revision': '9fdd56ef55fcbdd04c2bae3139ed89d2260ea492',
                'license': 'CC-BY-NC-SA-4.0',
                'files': [{
                    'name': 'karatimer.safetensors',
                    'size': weights.stat().st_size,
                    'sha256': hashlib.sha256(weights.read_bytes()).hexdigest(),
                    'url': weights.as_uri(),
                }],
            },
            'romajiasr_config': {
                'source': 'https://github.com/Xiantaidu/RomajiASR',
                'revision': '79f92eedc7e8f87ca3bc4dcf5d3178cb68c550af',
                'license': 'Apache-2.0',
                'files': [{
                    'name': 'model_safetensors.zip',
                    'size': romaji_zip.stat().st_size,
                    'sha256': hashlib.sha256(romaji_zip.read_bytes()).hexdigest(),
                    'url': romaji_zip.as_uri(),
                }],
            },
        },
        'karatimer_romajiasr': {
            'package_id': 'karatimer-romajiasr',
            'category': 'alignment',
            'name': 'Karatimer RomajiASR',
            'version': '2.0',
            'directory': 'Karatimer-RomajiASR-v2.0',
            'source': 'https://github.com/Jerry-at-GH/karatimer',
            'revision': '9fdd56ef55fcbdd04c2bae3139ed89d2260ea492',
            'license': 'CC-BY-NC-SA-4.0',
            'license_url': 'https://github.com/Jerry-at-GH/karatimer/blob/9fdd56ef55fcbdd04c2bae3139ed89d2260ea492/LICENSE',
            'split': {'source': 'karatimer_v2', 'prefix': 'syllables'},
            'declaration': {'type': 'karatimer-romajiasr', 'weights': 'model.safetensors', 'version': '2.0', 'package_id': 'karatimer-romajiasr'},
            'files': [
                {'name': 'config.json', 'size': len(cfg_bytes), 'sha256': hashlib.sha256(cfg_bytes).hexdigest(),
                 'from_source': 'romajiasr_config', 'archive_member': 'config.json'},
                {'name': 'phoneme_vocab.json', 'size': len(vocab_bytes), 'sha256': hashlib.sha256(vocab_bytes).hexdigest(),
                 'from_source': 'romajiasr_config', 'archive_member': 'phoneme_vocab.json'},
            ],
        },
    }
    (tmp_path / 'models.json').write_text(json.dumps(manifest), encoding='utf-8')
    monkeypatch.setattr(build_models, 'ROOT', tmp_path)

    output = tmp_path / 'output'
    cache = tmp_path / 'cache'
    build_models.build(output, cache)

    archive_path = output / 'Karatimer-RomajiASR-v2.0.zip'
    with zipfile.ZipFile(archive_path) as zf:
        names = zf.namelist()
    assert len(names) == len(set(names))
    assert names[0] == 'Karatimer-RomajiASR-v2.0/model.safetensors'
    assert names[1:] == sorted(names[1:])

    model = extract_model(archive_path, tmp_path / 'unpacked', 'Karatimer-RomajiASR-v2.0')
    source_record = json.loads((model / 'SOURCE.json').read_text(encoding='utf-8'))
    assert source_record['upstream'] == manifest['sources']['karatimer_v2']
    assert source_record['upstream_sources'] == {'romajiasr_config': manifest['sources']['romajiasr_config']}
    assert source_record['conversion']['operation'] == 'strip_namespace'
    assert source_record['conversion']['tensor_count'] == 1

    notice = (model / 'NOTICE.txt').read_text(encoding='utf-8')
    assert 'https://github.com/Xiantaidu/RomajiASR' in notice
    assert 'Apache-2.0' in notice
    assert 'config.json' in notice
    assert 'phoneme_vocab.json' in notice
    assert 'syllables.*' in notice

    extracted_weights = load_file(model / 'model.safetensors')
    assert set(extracted_weights) == {'encoder.weight'}
    assert (model / 'config.json').read_bytes() == cfg_bytes
    assert (model / 'phoneme_vocab.json').read_bytes() == vocab_bytes
