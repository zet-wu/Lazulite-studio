"""Standard-library ZIP installation shared by the service and portable helper."""
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import stat
import tempfile
import urllib.request
import zipfile


class InstallCancelled(Exception):
    pass


def checkpoint(cancel):
    if cancel():
        raise InstallCancelled()


def extract_model(archive, destination, name, *, cancel=lambda:False):
    destination = Path(destination)
    with zipfile.ZipFile(archive) as source:
        members = source.infolist()
        if not members:
            raise ValueError('模型 ZIP 为空')
        for item in members:
            checkpoint(cancel)
            raw = item.orig_filename
            path = PurePosixPath(raw)
            if (path.is_absolute() or '..' in path.parts or '\\' in raw or ':' in raw
                    or '\0' in raw or not path.parts or path.parts[0] != name
                    or stat.S_ISLNK(item.external_attr >> 16)):
                raise ValueError(f'模型 ZIP 路径非法：{raw}')
            target = destination.joinpath(*path.parts)
            if item.is_dir():
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                with source.open(item) as stream, target.open('xb') as output:
                    while block := stream.read(1024 * 1024):
                        checkpoint(cancel)
                        output.write(block)
        model = destination / name
        if not model.is_dir() or not any(p.is_file() for p in model.rglob('*')):
            raise ValueError('模型 ZIP 缺少预期模型目录或文件')
    return model


def vacant_target(target):
    if target.is_symlink() or os.path.lexists(target) and (not target.is_dir() or any(target.iterdir())):
        raise FileExistsError(f'目标目录已存在，请先检查或移走损坏目录后重试：{target}')


def validate_layout(package, model):
    for name in package['required_files']:
        file = model/name
        if not file.resolve().is_relative_to(model.resolve()) or not file.is_file() or file.stat().st_size == 0:
            raise ValueError(f'模型包缺少必要文件或文件为空：{name}')
    if package['category'] == 'alignment':
        value = json.loads((model/'alignment-model.json').read_text(encoding='utf-8'))
        expected = {'karatimer-romajiasr':'karatimer-romajiasr', 'karatimer-nest':'karatimer-nest',
                    'nextfire':'wav2vec2-ctc', 'mms-fa':'torchaudio-mms-fa'}.get(package['id'])
        if expected is not None and value.get('type') != expected:
            raise ValueError(f"模型类型与发行清单不符：{package['name']}")


def install_verified(package, directory, *, cancel=lambda:False, progress=lambda *args:None,
                     validate=lambda path:None, commit=lambda:None):
    directory = Path(directory)
    name = package['directory']
    if not name or name in ('.','..') or Path(name).name != name or '\\' in name or ':' in name:
        raise ValueError('模型目标必须是单个目录名')
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / package['directory']
    vacant_target(target)
    if shutil.disk_usage(directory).free < package['size'] + package['unpacked_size']:
        raise OSError(28, '磁盘空间不足，请更换模型目录或释放空间')
    checkpoint(cancel)
    with tempfile.TemporaryDirectory(prefix='.studio-model-', dir=directory) as work:
        work = Path(work)
        archive = work/'download.zip'
        received, checksum = 0, hashlib.sha256()
        progress('downloading', received)
        with urllib.request.urlopen(package['url'], timeout=20) as response, archive.open('wb') as output:
            read = getattr(response,'read1',response.read)
            while block := read(1024 * 1024):
                checkpoint(cancel)
                received += len(block)
                if received > package['size']:
                    raise ValueError('下载大小超过发行清单，请重新下载')
                checksum.update(block)
                output.write(block)
                progress('downloading', received)
        checkpoint(cancel)
        progress('verifying', received)
        if received != package['size'] or checksum.hexdigest() != package['sha256']:
            raise ValueError('下载大小或 SHA-256 与发行清单不符，请重试')
        with zipfile.ZipFile(archive) as source:
            if sum(item.file_size for item in source.infolist()) != package['unpacked_size']:
                raise ValueError('模型解压大小与发行清单不符，请重新下载')
        progress('extracting', received)
        model = extract_model(archive, work/'unpacked', package['directory'], cancel=cancel)
        validate_layout(package, model)
        validate(model)
        checkpoint(cancel)
        # The caller checks the fixed directory and disables cancellation under its queue lock.
        commit()
        progress('installing', received)
        vacant_target(target)
        if target.exists():
            target.rmdir()
        model.rename(target)
    return target
