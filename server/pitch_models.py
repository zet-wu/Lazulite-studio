"""Local catalog for optional official GAME 1.0 model directories."""
import os
from pathlib import Path
import threading
from zipfile import ZipFile, BadZipFile

SIZES = {'small': 46886125, 'medium': 184550485, 'large': 366297733}
LICENSE = 'CC-BY-NC-SA-4.0'
RELEASE = 'https://github.com/openvpi/GAME/releases/tag/v1.0.0'
_FILES = ('config.yaml', 'lang_map.json', 'model.pt')


def _model_id(size):
    return 'GAME-1.0-' + size


def recommended_model(device):
    return _model_id('small' if device == 'cpu' else 'medium')


def _file_state(path):
    stat = path.stat()
    if not path.is_file() or not stat.st_size:
        raise ValueError(f'模型文件为空或无效：{path.name}')
    return {'path': str(path), 'size': stat.st_size, 'mtime_ns': stat.st_mtime_ns}


def check_snapshot(snapshot):
    try:
        for item in snapshot['files']:
            if _file_state(Path(item['path'])) != item:
                raise ValueError('changed')
    except (OSError, ValueError) as exc:
        raise ValueError('GAME 模型文件已改变，请刷新并重新发起任务') from exc


class PitchModels:
    def __init__(self, preferences, package_root):
        self.preferences, self.package_root = preferences, package_root
        self.catalog = None
        self._scan_key = None
        self.lock = threading.RLock()

    def directory(self):
        if self.package_root is not None:
            custom = self.preferences.read()['values'].get('pitch.models_dir')
            return Path(custom) if custom else self.package_root / 'pitch-models'
        configured = os.getenv('STUDIO_PITCH_MODELS_DIR')
        return Path(configured) if configured else None

    def apply(self, path):
        if self.package_root is None: raise ValueError('服务端目录由部署配置管理')
        if path is not None and (not isinstance(path, str) or not Path(path).is_absolute()):
            raise ValueError('模型总目录必须为绝对路径')
        directory = Path(path) if path is not None else self.package_root / 'pitch-models'
        list(directory.iterdir())
        current = self.preferences.read()
        self.preferences.patch({'pitch.models_dir': path}, current['revision'])
        with self.lock:
            self.catalog = None
            self._scan_key = None

    def resolve(self, device, preference=None):
        preference = preference or self.preferences.read()['values'].get('studio:pitch-model', 'auto')
        ready = [item['id'] for item in self.scan(device, refresh=True)['items'] if item['status'] == 'ready']
        requested = _model_id(preference) if preference in SIZES else preference
        return next((identity for identity in (requested, recommended_model(device), *ready) if identity in ready), None)

    def capture(self, model_id, *, directory=None):
        if model_id not in {_model_id(size) for size in SIZES}:
            raise ValueError('GAME 模型 ID 无效')
        root = self.directory()
        if root is None and directory is None:
            raise FileNotFoundError('GAME 模型总目录尚未配置')
        directory = Path(directory) if directory is not None else (root / model_id).resolve()
        if missing := next((name for name in _FILES if not (directory / name).is_file()), None):
            raise FileNotFoundError(f'缺少模型文件：{missing}')
        paths = [directory / name for name in _FILES]
        files = [_file_state(path) for path in paths]
        from lazulite.pitch.game.config import read_config, read_languages
        model, _ = read_config(directory / 'config.yaml')
        languages = read_languages(directory / 'lang_map.json', model.num_languages)
        try:
            with ZipFile(directory / 'model.pt') as checkpoint:
                if not any(name.endswith('/data.pkl') for name in checkpoint.namelist()):
                    raise ValueError('缺少 PyTorch 权重表')
        except BadZipFile as exc:
            raise ValueError('GAME 权重文件不是有效的 PyTorch 检查点') from exc
        return {'id': model_id, 'name': model_id, 'type': 'game', 'directory': str(directory),
                'languages': sorted(languages), 'files': files}

    def scan(self, device, refresh=False):
        with self.lock:
            directory = self.directory()
            recommended = recommended_model(device)
            cache_key = (str(directory or ''), recommended)
            if not refresh and self.catalog is not None and self._scan_key == cache_key:
                return self.catalog
            items = []
            for size, download_bytes in SIZES.items():
                model_id = _model_id(size)
                entry = {'id': model_id, 'name': model_id, 'type': 'game', 'size': size,
                         'license': LICENSE, 'release_url': RELEASE, 'download_bytes': download_bytes,
                         'status': 'ready', 'languages': []}
                try:
                    entry['languages'] = self.capture(model_id)['languages']
                except FileNotFoundError as exc:
                    entry.update(status='missing', reason=str(exc))
                except (OSError, ValueError) as exc:
                    entry.update(status='invalid', reason=str(exc))
                items.append(entry)
            self._scan_key = cache_key
            self.catalog = {'schema_version': 'studio-pitch-models-v1', 'directory': str(directory or ''),
                            'editable': self.package_root is not None, 'recommended_model_id': recommended, 'items': items}
            return self.catalog
