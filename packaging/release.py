"""Prepare a release draft with completed archives; never publish automatically."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
from urllib.parse import quote

PACKAGING = Path(__file__).resolve().parent


def load_model_assets(models_path=PACKAGING / 'models.json'):
    manifest = json.loads(Path(models_path).read_text(encoding='utf-8'))
    return {f"{spec['directory']}.zip" for spec in manifest.values() if isinstance(spec, dict) and 'directory' in spec}


def load_targets(manifest_path=PACKAGING / 'runtime-manifest.json'):
    manifest = json.loads(Path(manifest_path).read_text(encoding='utf-8'))
    return tuple(manifest['targets'])


MODEL_ASSETS = load_model_assets()
MODEL_FILES = MODEL_ASSETS | {'model-downloads.json'}
TARGETS = load_targets()
ARCHIVE_RE = re.compile(rf"LazuliteStudio-({'|'.join(re.escape(target) for target in TARGETS)})\.7z(?:\.(\d{{3,}}))?")


def assets_in(directory):
    files = sorted(Path(directory).iterdir())
    groups = {target: [] for target in TARGETS}
    missing_models = MODEL_FILES - {p.name for p in files}
    if missing_models:
        raise ValueError(f'模型附件缺失：{sorted(missing_models)}')
    for path in files:
        if path.name in MODEL_FILES and path.is_file() and 0 < path.stat().st_size < 2 * 1024**3:
            continue
        match = ARCHIVE_RE.fullmatch(path.name)
        if not match or not path.is_file() or not 0 < path.stat().st_size < 2 * 1024**3:
            raise ValueError(f'无效 Release 附件或超过单附件限制：{path}')
        groups[match[1]].append(int(match[2]) if match[2] else 0)
    for target, parts in groups.items():
        if not parts or (parts != [0] and (len(parts) < 2 or sorted(parts) != list(range(1, len(parts) + 1)))):
            raise ValueError(f'{target} 附件缺失、分卷不连续或混入完整包')
    catalog = json.loads((Path(directory)/'model-downloads.json').read_text(encoding='utf-8'))
    if catalog['schema'] != 2: raise ValueError('模型下载清单版本无效')
    packages = [p for p in catalog['packages'] if p.get('distribution') == 'studio']
    if {p['file'] for p in packages} != MODEL_ASSETS:
        raise ValueError('模型下载清单与发行附件不一致')
    for item in packages:
        asset = Path(directory)/item['file']
        with asset.open('rb') as stream: checksum = hashlib.file_digest(stream,'sha256').hexdigest()
        if asset.stat().st_size != item['size'] or checksum != item['sha256']:
            raise ValueError(f"模型附件与清单大小或摘要不符：{item['file']}")
    return files


def api(endpoint, *args):
    return json.loads(subprocess.check_output(['gh', 'api', endpoint, *args], text=True))


def prepare_draft(directory):
    files = assets_in(directory)
    tag = os.environ['RELEASE_TAG']
    commit = os.environ['RELEASE_COMMIT']
    refs = api('repos/{owner}/{repo}/git/matching-refs/tags/' + quote(tag, safe=''))
    if any(ref['ref'] == 'refs/tags/' + tag for ref in refs):
        actual = api('repos/{owner}/{repo}/commits/' + quote(tag, safe=''))['sha']
        if actual != commit:
            raise ValueError('标签已移动，拒绝将其他提交的构建附到该标签')
    pages = api('repos/{owner}/{repo}/releases', '--paginate', '--slurp')
    existing = next((item for page in pages for item in page if item['tag_name'] == tag), None)
    if existing and not existing['draft']:
        raise ValueError('该版本已经发布，请使用新版本号；不会覆盖已发布附件')
    notes = f'Lazulite Studio {tag} 预发布\n\n源码提交：{commit}\n\n下载适合系统的完整 .7z 包。CUDA 若有分卷，请下载全部分卷，放在同一目录，从 .7z.001 解压。\n\nWindows 双击 start.exe；macOS 双击 start.command。主包包含运行时、词典和 Demucs。在设置「模型下载」中安装歌词对齐、BS Karaoke 和 GAME 模型，项目列表也能打开设置。\n\n手动安装时，将本 Release 的对齐模型 ZIP 解压到 models/，将 bs-karaoke.zip 解压到 vocal-models/，保留压缩包内的模型目录。GAME 从设置所列的固定上游版本获取，解压到 pitch-models/。使用自定义目录时解压到已应用的对应目录，并在「模型与资源」中刷新。\n\nmacOS 未经开发者签名或公证；此版本供试用反馈。\n'
    if existing:
        # Preserve the user's title and release notes. Pin a new tag to the built SHA.
        subprocess.run(['gh', 'release', 'edit', tag, '--draft', '--prerelease',
                        '--target', commit], check=True)
        # Clear old managed archives so a failed rerun cannot mix build versions.
        for asset in existing['assets']:
            if asset['name'] in MODEL_FILES or ARCHIVE_RE.fullmatch(asset['name']):
                subprocess.run(['gh', 'release', 'delete-asset', tag, asset['name'], '--yes'], check=True)
    else:
        with tempfile.TemporaryDirectory() as temp:
            body = Path(temp) / 'release-notes.txt'
            body.write_text(notes, encoding='utf-8')
            subprocess.run(['gh', 'release', 'create', tag, '--target', commit, '--draft', '--prerelease',
                            '--title', f'Lazulite Studio {tag}', '--notes-file', str(body)], check=True)
    for path in files:
        subprocess.run(['gh', 'release', 'upload', tag, str(path)], check=True)
    print(f'Release draft {tag} is ready; review and publish it on GitHub.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--assets', type=Path, required=True)
    prepare_draft(parser.parse_args().assets)
