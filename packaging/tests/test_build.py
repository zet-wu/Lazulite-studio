from pathlib import Path
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import build


def test_remove_only_foreign_installer_templates(tmp_path):
    site = tmp_path / 'runtime/python/Lib/site-packages'
    removed = ['setuptools/' + name for name in (
        'cli.exe', 'gui.exe', 'cli-32.exe', 'gui-32.exe', 'cli-arm64.exe', 'gui-arm64.exe')]
    removed += ['pip/_vendor/distlib/' + name for name in ('t32.exe', 'w32.exe', 't64-arm.exe', 'w64-arm.exe')]
    retained = ['setuptools/cli-64.exe', 'setuptools/gui-64.exe',
                'pip/_vendor/distlib/t64.exe', 'pip/_vendor/distlib/w64.exe',
                'other/cli-32.exe', 'setuptools/unexpected.exe', 'setuptools/__init__.py']
    for name in removed + retained:
        path = site / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b'fixture')
    report = build.remove_foreign_installer_templates(tmp_path)
    assert {item['path'] for item in report} == {
        'runtime/python/Lib/site-packages/' + name for name in removed}
    assert all(not (site / name).exists() for name in removed)
    assert all((site / name).is_file() for name in retained)
    assert build.remove_foreign_installer_templates(tmp_path) == []


def test_windows_runtime_is_deployed_beside_nested_tools(tmp_path):
    runtime = tmp_path / 'runtime/python'
    scripts = runtime / 'Scripts'
    scripts.mkdir(parents=True)
    names = ('msvcp140.dll', 'msvcp140_2.dll', 'vcruntime140.dll', 'vcruntime140_1.dll', 'vcomp140.dll')
    for name in names + ('unrelated.dll',):
        (scripts / name).write_bytes(name.encode())
    for name in ('python.exe', 'Scripts/pip.exe', 'Lib/site-packages/opencc/clib/bin/opencc.exe',
                 'Lib/site-packages/another/tool.exe'):
        path = runtime / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b'fixture')
    report = build.deploy_windows_runtime(tmp_path)
    assert len(report) == 2 * len(names)
    for directory in ('opencc/clib/bin', 'another'):
        folder = runtime / 'Lib/site-packages' / directory
        for name in names:
            assert (folder / name).read_bytes() == name.encode()
        assert not (folder / 'unrelated.dll').exists()
    conflict = runtime / 'Lib/site-packages/another/msvcp140.dll'
    conflict.write_bytes(b'different version')
    with pytest.raises(ValueError, match='冲突'):
        build.deploy_windows_runtime(tmp_path)
    (scripts / 'msvcp140.dll').unlink()
    with pytest.raises(ValueError, match='缺少'):
        build.deploy_windows_runtime(tmp_path)


def test_failed_build_does_not_leave_publishable_archives(tmp_path, monkeypatch):
    output = tmp_path / 'build'
    manifest = tmp_path / 'model-downloads.json'
    manifest.write_text('{"schema": 2, "packages": []}', encoding='utf-8')
    def fail(target, output, model_release_tag, model_repository, *, model_download_manifest=None):
        artifacts = output / 'artifacts'
        artifacts.mkdir()
        (artifacts / 'unverified.7z.001').write_bytes(b'not verified')
        (artifacts / 'unverified.7z.002').write_bytes(b'not verified')
        raise RuntimeError('simulated assembly failure')
    monkeypatch.setattr(build, 'build', fail)
    monkeypatch.setattr(sys, 'argv', [
        'build.py', '--target', 'windows-x64-cpu', '--output', str(output),
        '--model-release-tag', 'v1', '--model-download-manifest', str(manifest),
    ])
    with pytest.raises(SystemExit) as error:
        build.main()
    assert error.value.code == 1
    assert not list((output / 'artifacts').iterdir())
    assert 'simulated assembly failure' in (output / 'build.log').read_text()


def test_build_rejects_wrong_native_platform_before_downloads(tmp_path, monkeypatch):
    monkeypatch.setattr(build.platform, 'system', lambda: 'Linux')
    with pytest.raises(RuntimeError, match='原生架构'):
        build.build('windows-x64-cpu', tmp_path, 'v1', 'owner/repo')
    assert list(tmp_path.iterdir()) == []


def test_assembled_downloaders_run_isolated_with_non_ascii_path(tmp_path):
    import json,subprocess,zipfile,hashlib
    root=tmp_path/'程序 with spaces';root.mkdir()
    archive=tmp_path/'bs.zip'
    files=('bs_roformer_karaoke_frazer_becruily.ckpt','config_karaoke_frazer_becruily.yaml')
    with zipfile.ZipFile(archive,'w') as stream:
        for name in files:stream.writestr('bs-karaoke/'+name,b'fixture')
    spec={'id':'bs-karaoke','distribution':'studio','category':'vocal','name':'BS Karaoke','version':'1','directory':'bs-karaoke',
          'file':'bs-karaoke.zip','url':None,'size':archive.stat().st_size,'unpacked_size':14,
          'sha256':hashlib.sha256(archive.read_bytes()).hexdigest(),'required_files':list(files)}
    manifest=tmp_path/'model-downloads.json';manifest.write_text(json.dumps({'schema':2,'packages':[spec]}))
    build.model_downloads(root,'v1.2.3','owner/repo',models={'bs':{'directory':'bs-karaoke','package_id':'bs-karaoke'}},download_manifest=manifest)
    config_path=root/'model-downloads.json';config=json.loads(config_path.read_text())
    assert config['packages'][0]['url']=='https://github.com/owner/repo/releases/download/v1.2.3/bs-karaoke.zip'
    def run(category,answer):
        return subprocess.run([sys.executable,'-I','-X','utf8',str(root/f'download_{category}_models.py')],input=answer,text=True,capture_output=True,cwd=tmp_path)
    assert run('align','0\n').returncode==0
    assert run('vocal','0\n').returncode==0
    config['packages'][0]['url']=archive.as_uri();config_path.write_text(json.dumps(config))
    result=run('vocal','1\n0\n')
    assert result.returncode==0,result.stdout+result.stderr
    assert '安装完成' in result.stdout
    assert (root/'vocal-models/bs-karaoke'/files[0]).is_file()
    for path in (root/'vocal-models/bs-karaoke').iterdir():path.unlink()
    archive.unlink()
    assert run('vocal','1\n0\n').returncode==1


def test_licenses_reads_site_packages_and_prebuilt_frontend(tmp_path, monkeypatch):
    repo = tmp_path / 'repo'
    (repo / 'server/vendor/pkg').mkdir(parents=True)
    (repo / 'server/vendor/pkg/LICENSE').write_text('vendor license')
    (repo / 'server/vendor/pkg/helper.py').write_text('# ignored')
    (repo / 'vendor/Lazulite').mkdir(parents=True)
    (repo / 'vendor/Lazulite/LICENSE').write_text('agpl')
    (repo / 'vendor/Lazulite/THIRD_PARTY_LICENSES').write_text('third party')
    (repo / 'LICENSE').write_text('studio license')
    monkeypatch.setattr(build, 'ROOT', repo)

    root = tmp_path / 'dist'
    dist_info = root / 'runtime/python/lib/python3.12/site-packages/demo-1.0.dist-info'
    (dist_info / 'licenses').mkdir(parents=True)
    (dist_info / 'METADATA').write_text('Name: demo\nVersion: 1.0\n')
    (dist_info / 'licenses/LICENSE').write_text('mit')
    (dist_info / 'WHEEL').write_text('ignored')

    prebuilt = tmp_path / 'prebuilt-licenses'
    (prebuilt / 'frontend/1').mkdir(parents=True)
    (prebuilt / 'frontend/1/package.json').write_text('{"name":"dep"}')
    (prebuilt / 'frontend/1/LICENSE').write_text('mit')
    (prebuilt / 'frontend-dependencies.json').write_text('[]')

    build.licenses(root, frontend_licenses=prebuilt)

    assert (root / 'licenses/python/demo-1.0.dist-info/METADATA').read_text() == 'Name: demo\nVersion: 1.0\n'
    assert (root / 'licenses/python/demo-1.0.dist-info/licenses/LICENSE').read_text() == 'mit'
    assert not (root / 'licenses/python/demo-1.0.dist-info/WHEEL').exists()
    assert (root / 'licenses/frontend/1/LICENSE').read_text() == 'mit'
    assert (root / 'licenses/frontend-dependencies.json').read_text() == '[]'
    assert (root / 'licenses/Studio-LICENSE').read_text() == 'studio license'
    assert not (root / 'licenses/server-vendor/pkg/helper.py').exists()


def test_node_runtime_and_mcp_bundle_strip_npm_and_keep_license(tmp_path):
    import hashlib
    import io
    import os
    import tarfile
    import zipfile

    is_win = os.name == 'nt'
    archive_path = tmp_path / ('node.zip' if is_win else 'node.tar.gz')
    root_folder = 'node-v22.22.2-win-x64' if is_win else 'node-v22.22.2-darwin-arm64'
    binary_rel = 'node.exe' if is_win else 'bin/node'

    if is_win:
        with zipfile.ZipFile(archive_path, 'w') as zf:
            zf.writestr(f'{root_folder}/node.exe', b'node-binary')
            zf.writestr(f'{root_folder}/npm.cmd', b'should-be-excluded')
            zf.writestr(f'{root_folder}/node_modules/corepack/a.js', b'excluded')
            zf.writestr(f'{root_folder}/LICENSE', b'node-mit-license')
    else:
        with tarfile.open(archive_path, 'w:gz') as tf:
            for rel, data, mode in (
                (binary_rel, b'#!/bin/sh\necho node\n', 0o755),
                ('bin/npm', b'excluded', 0o755),
                ('bin/corepack', b'excluded', 0o755),
                ('include/node/node.h', b'excluded', 0o644),
                ('LICENSE', b'node-mit-license', 0o644),
            ):
                info = tarfile.TarInfo(f'{root_folder}/{rel}')
                info.size = len(data)
                info.mode = mode
                tf.addfile(info, io.BytesIO(data))

    sha = hashlib.sha256(archive_path.read_bytes()).hexdigest()
    spec = {'version': '22.22.2', 'url': archive_path.as_uri(), 'sha256': sha}

    dist_root = tmp_path / 'dist'
    build.node_runtime(dist_root, spec, tmp_path / 'dl', tmp_path / 'work')
    expected_bin = dist_root / 'runtime/node' / ('node.exe' if is_win else 'node')
    assert expected_bin.is_file()
    if not is_win:
        assert expected_bin.stat().st_mode & 0o111
    assert not (dist_root / 'runtime/node/npm').exists()
    assert not (dist_root / 'runtime/node/npm.cmd').exists()
    assert not (dist_root / 'runtime/node/corepack').exists()
    assert not (dist_root / 'runtime/node/include').exists()
    assert (dist_root / 'licenses/node/LICENSE').read_bytes() == b'node-mit-license'

    mcp_src = tmp_path / 'built-server.mjs'
    mcp_src.write_text('console.log("mcp");', encoding='utf-8')
    build.validate_mcp_bundle(mcp_src, dist_root / 'app/mcp')
    assert (dist_root / 'app/mcp/server.mjs').read_text(encoding='utf-8') == 'console.log("mcp");'


def test_validate_frontend_dist_strips_msw_and_rejects_external_urls(tmp_path):
    source = tmp_path / 'source'
    source.mkdir()
    (source / 'index.html').write_text('<html><script src="/assets/app.js"></script></html>')
    (source / 'mockServiceWorker.js').write_text('msw')
    dest = tmp_path / 'dest'
    build.validate_frontend_dist(source, dest)
    assert (dest / 'index.html').is_file()
    assert not (dest / 'mockServiceWorker.js').exists()

    (source / 'index.html').write_text('<html><script src="https://cdn.example.com/a.js"></script></html>')
    with pytest.raises(ValueError, match='外部地址'):
        build.validate_frontend_dist(source, tmp_path / 'dest-bad')


def test_ffmpeg_uses_matching_cache_without_downloading(tmp_path, monkeypatch):
    import json
    import os
    names = ('ffmpeg.exe', 'ffprobe.exe') if os.name == 'nt' else ('ffmpeg', 'ffprobe')
    spec = {'version': '9.0.2', 'source': 'https://example.com/ffmpeg.tar.xz', 'sha256': 'abc'}
    cache = tmp_path / 'ffmpeg-cache'
    (cache / 'bin').mkdir(parents=True)
    (cache / 'licenses').mkdir(parents=True)
    for name in names:
        (cache / 'bin' / name).write_bytes(b'binary')
    (cache / 'licenses/COPYING.LGPLv2.1').write_text('lgpl')
    (cache / 'spec.json').write_text(json.dumps(spec))

    monkeypatch.setattr(build, 'download', lambda *a, **k: (_ for _ in ()).throw(AssertionError('should not download')))
    root = tmp_path / 'root'
    build.ffmpeg(root, spec, tmp_path / 'dl', tmp_path / 'work', cache_dir=cache)
    for name in names:
        assert (root / 'runtime/ffmpeg' / name).read_bytes() == b'binary'
    assert (root / 'licenses/ffmpeg/COPYING.LGPLv2.1').read_text() == 'lgpl'


def test_main_requires_both_prebuilt_frontend_flags(tmp_path, monkeypatch):
    output = tmp_path / 'out'
    manifest = tmp_path / 'model-downloads.json'
    manifest.write_text('{"schema": 2, "packages": []}', encoding='utf-8')
    monkeypatch.setattr(sys, 'argv', [
        'build.py', '--target', 'windows-x64-cpu', '--output', str(output),
        '--model-release-tag', 'v1', '--model-download-manifest', str(manifest),
        '--frontend-dist', str(tmp_path / 'dist'),
    ])
    with pytest.raises(SystemExit) as error:
        build.main()
    assert error.value.code != 0


def test_main_requires_model_download_manifest(tmp_path, monkeypatch):
    output = tmp_path / 'out'
    monkeypatch.setattr(sys, 'argv', [
        'build.py', '--target', 'windows-x64-cpu', '--output', str(output),
        '--model-release-tag', 'v1',
    ])
    with pytest.raises(SystemExit) as error:
        build.main()
    assert error.value.code != 0
    assert not output.exists()

    monkeypatch.setattr(sys, 'argv', [
        'build.py', '--target', 'windows-x64-cpu', '--output', str(output),
        '--model-release-tag', 'v1', '--model-download-manifest', str(tmp_path / 'missing.json'),
    ])
    with pytest.raises(SystemExit) as error:
        build.main()
    assert error.value.code != 0
    assert not output.exists()


def test_model_downloads_validates_external_downloads_and_studio_filename(tmp_path):
    import json
    models = {
        'bs_karaoke': {'directory': 'bs-karaoke', 'package_id': 'bs-karaoke'},
        'external_downloads': [{'id': 'game-small', 'distribution': 'upstream', 'url': 'https://example.com/game.zip'}],
    }
    studio_item = {
        'id': 'bs-karaoke', 'distribution': 'studio', 'category': 'vocal',
        'name': 'BS Karaoke', 'version': '1', 'directory': 'bs-karaoke',
        'file': 'bs-karaoke.zip', 'url': None, 'size': 5, 'unpacked_size': 5,
        'sha256': '0' * 64, 'required_files': ['a'],
    }
    manifest = tmp_path / 'model-downloads.json'

    bad_file = tmp_path / 'root-bad-file'
    bad_file.mkdir()
    manifest.write_text(json.dumps({
        'schema': 2,
        'packages': [{**studio_item, 'file': 'wrong.zip'}, *models['external_downloads']],
    }))
    with pytest.raises(ValueError, match='文件名与目录不一致'):
        build.model_downloads(bad_file, 'v1.0.0', 'owner/repo', models=models, download_manifest=manifest)

    bad_ext = tmp_path / 'root-bad-ext'
    bad_ext.mkdir()
    manifest.write_text(json.dumps({
        'schema': 2,
        'packages': [studio_item, {'id': 'game-small', 'distribution': 'upstream', 'url': 'https://example.com/tampered.zip'}],
    }))
    with pytest.raises(ValueError, match='外部下载清单'):
        build.model_downloads(bad_ext, 'v1.0.0', 'owner/repo', models=models, download_manifest=manifest)

    good = tmp_path / 'root-good'
    good.mkdir()
    manifest.write_text(json.dumps({'schema': 2, 'packages': [studio_item, *models['external_downloads']]}))
    build.model_downloads(good, 'v1.0.0', 'owner/repo', models=models, download_manifest=manifest)
    written = json.loads((good / 'model-downloads.json').read_text(encoding='utf-8'))
    assert written['packages'][1] == models['external_downloads'][0]
