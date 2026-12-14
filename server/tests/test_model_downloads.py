import hashlib
import json
from pathlib import Path
import threading
import time
import zipfile

import pytest
from server.alignment_models import AlignmentModels
from server.vocal_models import VocalModels
from server.pitch_models import PitchModels
from server.runtime_settings import RuntimeSettings
from server.model_downloads import ModelDownloads
from server.model_installation import install_verified, InstallCancelled


def package(tmp_path, *, identity='mms-fa', name='MMS_FA', bad_hash=False, members=None):
    files = members or {name+'/alignment-model.json':json.dumps({'type':'torchaudio-mms-fa','weights':'model.pt','package_id':identity}),name+'/model.pt':'small opaque fixture'}
    archive=tmp_path/(name+'.zip')
    with zipfile.ZipFile(archive,'w') as stream:
        for key,value in files.items(): stream.writestr(key,value)
    return {'id':identity,'name':name,'version':'1','category':'alignment','directory':name,
            'size':archive.stat().st_size,'unpacked_size':sum(len(v.encode()) for v in files.values()),
            'sha256':'0'*64 if bad_hash else hashlib.sha256(archive.read_bytes()).hexdigest(),
            'url':archive.as_uri(),'required_files':['alignment-model.json','model.pt'],'source':'fixture','license':'fixture'}


def service(tmp_path, packages):
    root=tmp_path/'portable';root.mkdir()
    settings=RuntimeSettings(root/'settings.json')
    catalogs={'alignment':AlignmentModels(settings,root),'vocal':VocalModels(settings,root),'pitch':PitchModels(settings,root)}
    return ModelDownloads(catalogs,root,manifest={'schema':2,'packages':packages})


def wait(service, identity):
    deadline=time.monotonic()+5
    while time.monotonic()<deadline:
        task=service.get(identity)
        if task['status'] in ('completed','failed','cancelled'):return task
        time.sleep(.01)
    raise AssertionError(service.get(identity))


def test_install_refresh_duplicate_batch_failure_retry_and_custom_directory(tmp_path):
    good=package(tmp_path)
    bad=package(tmp_path,identity='other',name='Other',bad_hash=True)
    downloads=service(tmp_path,[good,bad])
    try:
        custom=tmp_path/'custom models';custom.mkdir()
        downloads.catalogs['alignment'].apply(str(custom))
        reply=downloads.enqueue(['mms-fa','mms-fa','other'])['items']
        assert reply[0]['task_id']==reply[1]['task_id']
        assert wait(downloads,reply[0]['task_id'])['status']=='completed'
        failed=wait(downloads,reply[2]['task_id'])
        assert failed['status']=='failed' and failed['error']['code']=='validation_failed'
        assert (custom/'MMS_FA/model.pt').is_file() and not (custom/'Other').exists()
        assert downloads.enqueue(['mms-fa'])['items'][0]['status']=='installed'
        bad['sha256']=hashlib.sha256((tmp_path/'Other.zip').read_bytes()).hexdigest()
        retry=downloads.enqueue(['other'])['items'][0]
        assert retry['task_id']!=failed['id']
        assert wait(downloads,retry['task_id'])['status']=='completed'
        assert downloads.snapshot()['groups'][0]['packages'][0]['status']=='installed'
        assert not list(custom.glob('.studio-model-*'))
        assert downloads.cancel(reply[0]['task_id'])['status']=='completed'
    finally:downloads.close()


def test_cancel_and_directory_lock_only_cover_active_category(tmp_path,monkeypatch):
    from server import model_downloads
    downloads=service(tmp_path,[package(tmp_path)])
    entered=threading.Event();release=threading.Event()
    original=model_downloads.install_verified
    def pause(*args,**kwargs):
        entered.set();release.wait(5)
        return original(*args,**kwargs)
    monkeypatch.setattr(model_downloads,'install_verified',pause)
    try:
        identity=downloads.enqueue(['mms-fa'])['items'][0]['task_id']
        assert entered.wait(2)
        with pytest.raises(ValueError,match='取消'):
            with downloads.directory_change('alignment'):pass
        with downloads.directory_change('pitch'):pass
        downloads.cancel(identity);release.set()
        assert wait(downloads,identity)['status']=='cancelled'
        assert not (downloads.package_root/'models/MMS_FA').exists()
        with downloads.directory_change('alignment'):pass
    finally:release.set();downloads.close()


def test_corrupt_existing_directory_and_readonly_deployment_are_preserved(tmp_path):
    downloads=service(tmp_path,[package(tmp_path)])
    target=downloads.package_root/'models/MMS_FA';target.mkdir(parents=True)
    (target/'user.txt').write_text('keep')
    try:
        assert downloads.enqueue(['mms-fa'])['items'][0]['status']=='failed'
        assert (target/'user.txt').read_text()=='keep'
        downloads.can_install=False;downloads.reason='read only'
        with pytest.raises(PermissionError):downloads.enqueue(['mms-fa'])
        assert not downloads.tasks
    finally:downloads.close()


@pytest.mark.parametrize('entry',['/MMS_FA/model.pt','MMS_FA/../../escape','C:/escape','MMS_FA\\escape','other/model.pt','MMS_FA'])
def test_verified_installer_rejects_paths_and_cleans_only_its_staging(tmp_path,entry):
    pkg=package(tmp_path,members={entry:'bad'})
    target=tmp_path/'models';target.mkdir();(target/'user.txt').write_text('keep')
    with pytest.raises(ValueError):install_verified(pkg,target)
    assert sorted(p.name for p in target.iterdir())==['user.txt']


def test_cancellation_at_commit_preserves_placeholder_and_late_cancel_cannot_lie(tmp_path):
    pkg=package(tmp_path);root=tmp_path/'models';placeholder=root/'MMS_FA';placeholder.mkdir(parents=True)
    def stop():raise InstallCancelled()
    with pytest.raises(InstallCancelled):install_verified(pkg,root,commit=stop)
    assert list(placeholder.iterdir())==[]
    installed=install_verified(pkg,root)
    assert (installed/'model.pt').is_file()


def test_http_downloads_work_without_project_and_block_directory_patch_bypasses(tmp_path,monkeypatch):
    from fastapi.testclient import TestClient
    from server.app import create_app
    from server.auth import Settings
    from server import model_downloads
    root=tmp_path/'portable';root.mkdir()
    pkg=package(tmp_path)
    (root/'model-downloads.json').write_text(json.dumps({'schema':2,'packages':[pkg]}))
    entered=threading.Event();release=threading.Event()
    original=model_downloads.install_verified
    def pause(*args,**kwargs):
        entered.set();release.wait(5)
        return original(*args,**kwargs)
    monkeypatch.setattr(model_downloads,'install_verified',pause)
    app=create_app(root/'data',Settings(mode='local'),runtime_identity={'data_dir':str(root/'data')})
    custom=tmp_path/'custom';custom.mkdir()
    with TestClient(app) as client:
        try:
            catalog = client.get('/api/v1/model-downloads')
            assert catalog.json()['can_install']
            assert all(group['editable'] is True and group['directory'] and group['target_directory'] for group in catalog.json()['groups'])
            assert client.post('/api/v1/model-downloads',json={'package_ids':['mms-fa'],'url':'file:///ignored'}).status_code==422
            task=client.post('/api/v1/model-downloads',json={'package_ids':['mms-fa']}).json()['items'][0]['task_id']
            assert entered.wait(2)
            assert client.get('/api/v1/model-downloads/'+task).status_code==200
            assert client.post('/api/v1/alignment-models/directory',json={'path':str(custom)}).status_code==422
            settings=client.get('/api/v1/settings')
            assert client.patch('/api/v1/settings',json={'changes':{'alignment.models_dir':str(custom)}},headers={'if-match':settings.headers['etag']}).status_code==422
            assert client.patch('/api/v1/settings',json={'changes':{'pitch.models_dir':str(custom)}},headers={'if-match':settings.headers['etag']}).status_code==200
            assert client.post('/api/v1/model-downloads/'+task+'/cancel').json()['status']=='cancelled'
            release.set()
            assert wait(app.state.model_downloads,task)['status']=='cancelled'
            assert client.get('/api/v1/model-downloads/missing').status_code==404
        finally:release.set()


def test_http_readonly_service_rejects_installation(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    from server.app import create_app
    from server.auth import Settings
    models_dir = tmp_path / 'srv-models'
    vocal_dir = tmp_path / 'srv-vocal'
    pitch_dir = tmp_path / 'srv-pitch'
    for d in (models_dir, vocal_dir, pitch_dir):
        d.mkdir()
    blocked = models_dir / 'Karatimer-RomajiASR-v2.2.1'
    blocked.mkdir()
    monkeypatch.setenv('STUDIO_ALIGNMENT_MODELS_DIR', str(models_dir))
    monkeypatch.setenv('STUDIO_VOCAL_MODELS_DIR', str(vocal_dir))
    monkeypatch.setenv('STUDIO_PITCH_MODELS_DIR', str(pitch_dir))

    original_iterdir = Path.iterdir
    def guarded_iterdir(path):
        if path == blocked:
            raise PermissionError(13, 'Permission denied', str(path))
        return original_iterdir(path)
    monkeypatch.setattr(Path, 'iterdir', guarded_iterdir)

    with TestClient(create_app(tmp_path/'data',Settings(trusted_gateway=True))) as client:
        result=client.get('/api/v1/model-downloads')
        assert result.status_code==200 and not result.json()['can_install']
        groups = result.json()['groups']
        assert len(groups) == 3
        for group in groups:
            assert group['editable'] is False
            assert group['directory'] == ''
            assert group['target_directory'] == ''
        payload_text = result.text
        for secret in (str(models_dir), str(vocal_dir), str(pitch_dir)):
            assert secret not in payload_text
        romaji = next(p for g in groups for p in g['packages'] if p['id'] == 'karatimer-romajiasr')
        nest = next(p for g in groups for p in g['packages'] if p['id'] == 'karatimer-nest')
        assert romaji['version'] == '2.2.1' and romaji['directory'] == 'Karatimer-RomajiASR-v2.2.1'
        assert romaji['status'] == 'invalid' and 'Permission denied' in romaji['reason']
        assert nest['version'] == '2.2.1' and nest['directory'] == 'Karatimer-NEST-v2.2.1'
        assert all(p['id']!='hubert-mora-ctc' for group in groups for p in group['packages'])
        assert client.post('/api/v1/model-downloads',json={'package_ids':['karatimer-romajiasr']}).status_code==403


def test_snapshot_reuses_cache_and_enqueue_scans_each_category_once(tmp_path, monkeypatch):
    packages = [
        package(tmp_path, identity='pkg-a', name='ModelA'),
        package(tmp_path, identity='pkg-b', name='ModelB'),
        package(tmp_path, identity='pkg-c', name='ModelC'),
    ]
    downloads = service(tmp_path, packages)
    scan_calls = []
    original_scan = downloads.scan
    def tracked_scan(category, refresh=False):
        scan_calls.append((category, refresh))
        return original_scan(category, refresh=refresh)
    monkeypatch.setattr(downloads, 'scan', tracked_scan)

    pitch_captures = []
    original_capture = downloads.catalogs['pitch'].capture
    def tracked_capture(*args, **kwargs):
        pitch_captures.append(args[0])
        return original_capture(*args, **kwargs)
    monkeypatch.setattr(downloads.catalogs['pitch'], 'capture', tracked_capture)

    try:
        downloads.snapshot()
        assert scan_calls == [('alignment', False), ('vocal', False), ('pitch', False)]
        assert len(pitch_captures) == 3

        scan_calls.clear()
        pitch_captures.clear()
        downloads.snapshot()
        downloads.snapshot()
        assert scan_calls == [('alignment', False), ('vocal', False), ('pitch', False)] * 2
        assert pitch_captures == []

        scan_calls.clear()
        downloads.snapshot(refresh=True)
        assert scan_calls == [('alignment', True), ('vocal', True), ('pitch', True)]
        assert len(pitch_captures) == 3

        scan_calls.clear()
        reply = downloads.enqueue(['pkg-a', 'pkg-b', 'pkg-c'])['items']
        assert scan_calls == [('alignment', True)]
        for item in reply:
            assert wait(downloads, item['task_id'])['status'] == 'completed'
        assert ('alignment', True) in scan_calls[1:]
    finally:
        downloads.close()


def test_unreadable_target_directory_returns_invalid_instead_of_500_or_403(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    from server.app import create_app
    from server.auth import Settings

    root = tmp_path / 'portable'; root.mkdir()
    pkg = package(tmp_path)
    (root / 'model-downloads.json').write_text(json.dumps({'schema': 2, 'packages': [pkg]}))
    app = create_app(root / 'data', Settings(mode='local'), runtime_identity={'data_dir': str(root / 'data')})
    blocked = root / 'models' / 'MMS_FA'
    blocked.mkdir(parents=True)

    original_iterdir = Path.iterdir
    def guarded_iterdir(path):
        if path == blocked:
            raise PermissionError('access denied')
        return original_iterdir(path)
    monkeypatch.setattr(Path, 'iterdir', guarded_iterdir)

    with TestClient(app) as client:
        catalog = client.get('/api/v1/model-downloads')
        assert catalog.status_code == 200
        mms = next(p for g in catalog.json()['groups'] for p in g['packages'] if p['id'] == 'mms-fa')
        assert mms['status'] == 'invalid' and '权限' in mms['reason']

        enqueued = client.post('/api/v1/model-downloads', json={'package_ids': ['mms-fa']})
        assert enqueued.status_code == 200
        item = enqueued.json()['items'][0]
        assert item['status'] == 'failed' and '权限' in item['error']
