from pathlib import Path
import sys
import hashlib,json
from unittest.mock import Mock

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import release


def assets(root):
    names = [f'LazuliteStudio-{target}.7z' for target in release.TARGETS] + sorted(release.MODEL_FILES)
    for name in names:
        (root / name).write_bytes(b'asset')
    packages=[{'distribution':'studio','file':name,'size':5,'sha256':hashlib.sha256(b'asset').hexdigest()} for name in release.MODEL_ASSETS]
    (root/'model-downloads.json').write_text(json.dumps({'schema':2,'packages':packages}))
    return names


def test_requires_models_and_contiguous_main_volumes(tmp_path):
    assets(tmp_path)
    assert len(release.assets_in(tmp_path)) == len(release.TARGETS)+len(release.MODEL_FILES)
    cpu = tmp_path / 'LazuliteStudio-windows-x64-cpu.7z'
    cpu.rename(cpu.with_suffix('.7z.001'))
    with pytest.raises(ValueError):
        release.assets_in(tmp_path)
    cpu.with_suffix('.7z.002').write_bytes(b'volume')
    assert len(release.assets_in(tmp_path)) == len(release.TARGETS)+len(release.MODEL_FILES)+1
    (tmp_path / 'bs-karaoke.zip').unlink()
    with pytest.raises(ValueError, match='模型附件缺失'):
        release.assets_in(tmp_path)


def test_draft_replaces_managed_assets_but_preserves_other_assets(tmp_path, monkeypatch):
    names = assets(tmp_path)
    monkeypatch.setenv('RELEASE_TAG', 'v1')
    monkeypatch.setenv('RELEASE_COMMIT', 'commit')
    response = Mock(side_effect=[[], [[{'tag_name':'v1','draft':True,'assets':[
        {'name':name} for name in names + ['user-notes.txt']]}]]])
    monkeypatch.setattr(release, 'api', response)
    calls = Mock()
    monkeypatch.setattr(release.subprocess, 'run', calls)
    release.prepare_draft(tmp_path)
    deleted = [call.args[0][4] for call in calls.call_args_list if call.args[0][2] == 'delete-asset']
    assert set(deleted) == set(names)
    assert sum(call.args[0][2] == 'upload' for call in calls.call_args_list) == len(release.TARGETS)+len(release.MODEL_FILES)


@pytest.mark.parametrize('moved', [False, True])
def test_published_release_or_moved_tag_never_mutated(tmp_path, monkeypatch, moved):
    assets(tmp_path)
    monkeypatch.setenv('RELEASE_TAG', 'v1')
    monkeypatch.setenv('RELEASE_COMMIT', 'commit')
    replies = [[{'ref':'refs/tags/v1'}], {'sha':'different'}] if moved else [[], [[{'tag_name':'v1','draft':False}]]]
    monkeypatch.setattr(release, 'api', Mock(side_effect=replies))
    run = Mock()
    monkeypatch.setattr(release.subprocess, 'run', run)
    with pytest.raises(ValueError):
        release.prepare_draft(tmp_path)
    run.assert_not_called()


def test_assets_in_checks_model_size_without_hashing_zip(tmp_path):
    assets(tmp_path)
    catalog_path = tmp_path / 'model-downloads.json'
    catalog = json.loads(catalog_path.read_text(encoding='utf-8'))
    catalog['packages'][0]['sha256'] = '0' * 64
    catalog_path.write_text(json.dumps(catalog), encoding='utf-8')
    assert len(release.assets_in(tmp_path)) == len(release.TARGETS) + len(release.MODEL_FILES)

    target_zip = tmp_path / catalog['packages'][0]['file']
    target_zip.write_bytes(b'asset-mismatch')
    with pytest.raises(ValueError, match='大小不符'):
        release.assets_in(tmp_path)
