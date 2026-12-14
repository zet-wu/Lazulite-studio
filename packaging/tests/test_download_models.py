from pathlib import Path
import hashlib
import json
import sys
import zipfile
import pytest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import download_models as downloader


def package(path, name='MMS_FA', category='alignment', members=None):
    members=members or [(name+'/model.pt',b'weights'),(name+'/alignment-model.json',b'{"type":"torchaudio-mms-fa","weights":"model.pt"}')]
    with zipfile.ZipFile(path,'w') as stream:
        for key,data in members:stream.writestr(key,data)
    return dict(id=name,name=name,version='1',directory=name,category=category,url=path.as_uri(),
                size=path.stat().st_size,sha256=hashlib.sha256(path.read_bytes()).hexdigest(),
                unpacked_size=sum(len(data) for _,data in members),required_files=['model.pt'])


def test_install_skip_verified_file_retry_and_applied_directory(tmp_path):
    root=tmp_path/'程序 with spaces';root.mkdir()
    custom=tmp_path/'custom';custom.mkdir()
    (root/'data').mkdir();(root/'data/settings.json').write_text(json.dumps({'values':{'alignment.models_dir':str(custom)}}))
    pkg=package(tmp_path/'model.zip')
    bad={**pkg,'sha256':'0'*64}
    with pytest.raises(ValueError,match='SHA-256'):downloader.install(root,bad)
    assert not (custom/'MMS_FA').exists()
    downloader.install(root,pkg)
    assert (custom/'MMS_FA/model.pt').read_bytes()==b'weights'
    downloader.install(root,{**pkg,'url':'invalid:never-requested'})
    assert not list(custom.glob('.studio-model-*'))


def test_install_resolves_relative_custom_directory_against_root(tmp_path, monkeypatch):
    root = tmp_path / 'portable'
    root.mkdir()
    elsewhere = tmp_path / 'elsewhere'
    elsewhere.mkdir()
    (root / 'data').mkdir()
    (root / 'data/settings.json').write_text(json.dumps({'values': {'alignment.models_dir': 'custom/align'}}))
    pkg = package(tmp_path / 'model.zip')
    monkeypatch.chdir(elsewhere)
    downloader.install(root, pkg)
    assert (root / 'custom/align/MMS_FA/model.pt').read_bytes() == b'weights'
    assert not (elsewhere / 'custom').exists()


def test_dynamic_menu_uses_manifest_and_batch_preserves_success(tmp_path,monkeypatch):
    good=package(tmp_path/'model.zip')
    missing={**good,'id':'missing','name':'Missing','directory':'Missing','url':(tmp_path/'missing.zip').as_uri()}
    answers=iter(['a','0']);monkeypatch.setattr('builtins.input',lambda _:next(answers))
    downloader.menu(tmp_path,{'schema':2,'packages':[good,missing]})
    assert (tmp_path/'models/MMS_FA/model.pt').is_file()
    assert not (tmp_path/'models/Missing').exists()


@pytest.mark.parametrize('error',[KeyboardInterrupt,EOFError])
def test_helper_cancellation(tmp_path,monkeypatch,error):
    monkeypatch.setattr(downloader,'__file__',str(tmp_path/'download_models.py'))
    (tmp_path/'model-downloads.json').write_text(json.dumps({'schema':2,'packages':[]}))
    def stop(*args):raise error()
    monkeypatch.setattr('builtins.input',stop)
    assert downloader.main('vocal')==0
