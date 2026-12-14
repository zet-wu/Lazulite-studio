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
    torch = pytest.importorskip('torch')
    from safetensors.torch import save_file, load_file
    source = tmp_path / 'all.safetensors'
    tensors = {'main.encoder.weight': torch.arange(8, dtype=torch.float32).reshape(2, 4),
               'main.voice.output.bias': torch.ones(2, dtype=torch.bfloat16),
               'main.vowel.bias': torch.zeros(8), 'letters.tokens.bias': torch.ones(32),
               'syllables.tokens.bias': torch.ones(117)}
    save_file(tensors, source)
    output = tmp_path / 'main.safetensors'
    record = build_models.split_weights(source, output, 'main')
    actual = load_file(output)
    assert record['tensor_count'] == 3
    assert set(actual) == {'encoder.weight', 'voice.output.bias', 'vowel.bias'}
    for key, value in actual.items():
        expected = tensors['main.' + key]
        assert value.dtype == expected.dtype and torch.equal(value, expected)


def test_models_manifest_targets_karatimer_v221():
    manifest = json.loads((Path(build_models.ROOT) / 'models.json').read_text(encoding='utf-8'))
    assert 'karatimer_v2' not in manifest['sources']
    assert 'romajiasr_config' not in manifest['sources']
    v221 = manifest['sources']['karatimer_v221']
    assert v221['revision'] == 'f8bf9fcb9ad5ba1ef39b28ee01f7a69ee231978d'
    assert v221['files'][0]['size'] == 2082114236
    assert v221['files'][0]['sha256'] == '62880d9822610b1fcb4d2b59a6b7679de45f2423b463e3d870488cd37ab59bfc'

    romaji = manifest['karatimer_romajiasr']
    assert romaji['version'] == '2.2.1'
    assert romaji['directory'] == 'Karatimer-RomajiASR-v2.2.1'
    assert romaji['split'] == {'source': 'karatimer_v221', 'prefix': 'syllables'}
    assert romaji['declaration']['version'] == '2.2.1'
    assert [f['name'] for f in romaji['files']] == ['LICENSE', 'NOTICE', 'english.tsv.gz']

    nest = manifest['karatimer_nest']
    assert nest['version'] == '2.2.1'
    assert nest['directory'] == 'Karatimer-NEST-v2.2.1'
    assert nest['split'] == {'source': 'karatimer_v221', 'prefix': 'main'}
    assert nest['declaration']['version'] == '2.2.1'
    assert [f['name'] for f in nest['files']] == ['LICENSE', 'NOTICE', 'english.tsv.gz', 'sustain.json']


def test_split_and_from_source_record_upstream_attribution(tmp_path, monkeypatch):
    import zipfile
    torch = pytest.importorskip('torch')
    from safetensors.torch import save_file, load_file

    weights = tmp_path / 'karatimer.safetensors'
    save_file({
        'syllables.encoder.weight': torch.arange(4, dtype=torch.float32),
        'main.encoder.weight': torch.ones(4, dtype=torch.float32),
    }, weights)

    extra_bytes = b'{"extra": 1}\n'
    extra_zip = tmp_path / 'extra.zip'
    with zipfile.ZipFile(extra_zip, 'w') as zf:
        zf.writestr('extra.json', extra_bytes)

    manifest = {
        'schema': 1,
        'sources': {
            'karatimer_v221': {
                'source': 'https://github.com/Jerry-at-GH/karatimer',
                'revision': 'f8bf9fcb9ad5ba1ef39b28ee01f7a69ee231978d',
                'license': 'CC-BY-NC-SA-4.0',
                'files': [{
                    'name': 'karatimer.safetensors',
                    'size': weights.stat().st_size,
                    'sha256': hashlib.sha256(weights.read_bytes()).hexdigest(),
                    'url': weights.as_uri(),
                }],
            },
            'extra_source': {
                'source': 'https://example.com/extra',
                'revision': '1234567890abcdef',
                'license': 'Apache-2.0',
                'files': [{
                    'name': 'extra.zip',
                    'size': extra_zip.stat().st_size,
                    'sha256': hashlib.sha256(extra_zip.read_bytes()).hexdigest(),
                    'url': extra_zip.as_uri(),
                }],
            },
        },
        'karatimer_romajiasr': {
            'package_id': 'karatimer-romajiasr',
            'category': 'alignment',
            'name': 'Karatimer RomajiASR',
            'version': '2.2.1',
            'directory': 'Karatimer-RomajiASR-v2.2.1',
            'source': 'https://github.com/Jerry-at-GH/karatimer',
            'revision': 'f8bf9fcb9ad5ba1ef39b28ee01f7a69ee231978d',
            'license': 'CC-BY-NC-SA-4.0',
            'license_url': 'https://github.com/Jerry-at-GH/karatimer/blob/f8bf9fcb9ad5ba1ef39b28ee01f7a69ee231978d/LICENSE',
            'split': {'source': 'karatimer_v221', 'prefix': 'syllables'},
            'declaration': {'type': 'karatimer-romajiasr', 'weights': 'model.safetensors', 'version': '2.2.1', 'package_id': 'karatimer-romajiasr'},
            'files': [
                {'name': 'extra.json', 'size': len(extra_bytes), 'sha256': hashlib.sha256(extra_bytes).hexdigest(),
                 'from_source': 'extra_source', 'archive_member': 'extra.json'},
            ],
        },
    }
    (tmp_path / 'models.json').write_text(json.dumps(manifest), encoding='utf-8')
    monkeypatch.setattr(build_models, 'ROOT', tmp_path)

    output = tmp_path / 'output'
    cache = tmp_path / 'cache'
    build_models.build(output, cache)

    archive_path = output / 'Karatimer-RomajiASR-v2.2.1.zip'
    with zipfile.ZipFile(archive_path) as zf:
        names = zf.namelist()
    assert len(names) == len(set(names))
    assert names[0] == 'Karatimer-RomajiASR-v2.2.1/model.safetensors'
    assert names[1:] == sorted(names[1:])

    model = extract_model(archive_path, tmp_path / 'unpacked', 'Karatimer-RomajiASR-v2.2.1')
    source_record = json.loads((model / 'SOURCE.json').read_text(encoding='utf-8'))
    assert source_record['upstream'] == manifest['sources']['karatimer_v221']
    assert source_record['upstream_sources'] == {'extra_source': manifest['sources']['extra_source']}
    assert source_record['conversion']['operation'] == 'strip_namespace'
    assert source_record['conversion']['tensor_count'] == 1

    notice = (model / 'NOTICE.txt').read_text(encoding='utf-8')
    assert 'from Karatimer v2.2.1;' in notice
    assert 'https://example.com/extra' in notice
    assert 'Apache-2.0' in notice
    assert 'extra.json' in notice
    assert 'syllables.*' in notice

    extracted_weights = load_file(model / 'model.safetensors')
    assert set(extracted_weights) == {'encoder.weight'}
    assert (model / 'extra.json').read_bytes() == extra_bytes
