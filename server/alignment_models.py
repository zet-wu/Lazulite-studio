"""Alignment catalog and frozen execution resources, independent of project data."""
from collections import OrderedDict
from dataclasses import asdict
import json
import os
from pathlib import Path
import threading
import uuid
from lazulite.alignment.japanese.backend import describe_model, UnsupportedModel
from lazulite.alignment.japanese.input import VERSION

CAPABILITIES = ('input_unit', 'supports_tone_digits', 'supports_smart_extend', 'recommended_smart_extend')


# Additional adapters may participate without changing the voting algorithm.
PRIORITY = ('karatimer-romajiasr', 'karatimer-nest', 'wav2vec2-ctc', 'torchaudio-mms-fa', 'hubert-mora-ctc')
DEFAULT_PACKAGES = ('karatimer-romajiasr', 'karatimer-nest', 'nextfire')
STANDARD_DIRECTORIES = {'karatimer-romajiasr':'Karatimer-RomajiASR-v2.2.1', 'karatimer-nest':'Karatimer-NEST-v2.2.1', 'nextfire':'NextFire-karaoke-ja-Latn'}
FROZEN_DEFAULTS = {'audio_source':'vocals', 'crop_vocals':True, 'use_hints':False, 'line_blank':False,
                   'rest_blank':False, 'rest_token':False, 'scope_envelope_ids':None, 'vocal_result_id':None}


def candidate_options(options):
    return {**FROZEN_DEFAULTS, **options}


def priority(model):
    rank = PRIORITY.index(model['type']) if model['type'] in PRIORITY else len(PRIORITY)
    if model['type'] == 'wav2vec2-ctc' and model['package_id'] != 'nextfire': rank = len(PRIORITY)
    return (rank, model['type'], Path(model['path']).name)


def resolve_smart_extend(mode, model):
    if 'members' in model:
        return any(m['recommended_smart_extend'] for m in model['members'])
    if not model.get('supports_smart_extend', True):
        return False
    return model['recommended_smart_extend'] if mode == 'auto' else mode == 'on'


def reading_options(options, model):
    enabled = options['normalize_input']
    return {'normalize_input': enabled, 'convert_particles': enabled and options['convert_particles'],
            'strip_tone_digits': enabled and model['supports_tone_digits'] and options['strip_tone_digits']}


def model_snapshot(path):
    path = Path(path).resolve()
    info = describe_model(path)
    package_id, version = info.get('package_id'), info.get('version')
    files = list(info['files'])
    if info['type'] == 'wav2vec2-ctc':
        # Recognize existing official HF installs by their configuration, vocabulary and provenance.
        cfg = json.loads((path/'config.json').read_text(encoding='utf-8'))
        source = path/'SOURCE.json'
        readme = path/'README.md'
        provenance = (source.is_file() and json.loads(source.read_text(encoding='utf-8')).get('source') == 'https://huggingface.co/NextFire/mms-300m-ForcedAligner-karaoke-ja-Latn'
                      or readme.is_file() and 'NextFire/karaoke-mugen-timings' in readme.read_text(encoding='utf-8'))
        vocab = {**{c:i for i,c in enumerate('abcdefghijklmnopqrstuvwxyz',1)}, "'":27, '[UNK]':28, '[PAD]':29, '|':0, '<s>':30, '</s>':31}
        official = provenance and cfg.get('hidden_size') == 1024 and cfg.get('num_hidden_layers') == 24 and info['vocabulary'] == vocab
        package_id = 'nextfire' if official else None
        version = version or ('2ab2b5f' if official else None)
        files.extend(f for f in (source, readme) if f.is_file())
    return {'path': str(path), 'name': info.get('name', 'NextFire' if package_id == 'nextfire' else path.name),
            'package_id': package_id, 'version': version, 'type': info['type'], 'input_version': VERSION,
            'input_resources': (
                {'english': str(path/'english.tsv.gz'), 'sustain': str(path/'sustain.json')}
                if info['type'] == 'karatimer-nest'
                else {'english': str(path/'english.tsv.gz')}
                if info['type'] == 'karatimer-romajiasr'
                else None
            ),
            'vocabulary': info['vocabulary'], 'blank': info['blank'], 'columns': info['columns'],
            'frames': asdict(info['frames']), 'normalize': info['normalize'],
            'special_tokens': list(info['special_tokens']), **{key: info[key] for key in CAPABILITIES},
            'files': [{'path': str(f.resolve()), 'size': f.stat().st_size, 'mtime_ns': f.stat().st_mtime_ns} for f in dict.fromkeys(files)]}


def check_snapshot(snapshot):
    if 'members' in snapshot:
        for member in snapshot['members']:
            check_snapshot(member)
        return
    try:
        files = snapshot['files']
        if not isinstance(files, list):
            raise TypeError
        for item in files:
            path = Path(item['path'])
            stat = path.stat()
            if not path.is_file() or stat.st_size != item['size'] or stat.st_mtime_ns != item['mtime_ns']:
                raise ValueError(f"模型 {snapshot['name']} 文件已改变，请重新预览并发起任务")
    except (OSError, KeyError, TypeError) as exc:
        raise ValueError(f"模型 {snapshot['name']} 文件已丢失或改变，请重新发起任务") from exc


class AlignmentModels:
    def __init__(self, settings=None, package_root=None):
        self.settings, self.package_root = settings, package_root
        self.catalog = None
        self.models = {}
        self.previews: OrderedDict[str, dict] = OrderedDict()
        self.lock = threading.RLock()

    def directory(self):
        if self.package_root is not None:
            custom = self.settings.read()['values'].get('alignment.models_dir')
            return Path(custom) if custom else self.package_root/'models'
        value = os.getenv('STUDIO_ALIGNMENT_MODELS_DIR')
        return Path(value) if value else None

    def scan_error(self, exc, root):
        if self.package_root is not None:
            return str(exc)
        if isinstance(exc, OSError):
            return exc.strerror or type(exc).__name__
        return str(exc).replace(str(root), '[models]') if root is not None else str(exc)

    def scan(self, refresh=False):
        with self.lock:
            root = self.directory()
            if not refresh and self.catalog is not None and self.catalog['directory'] == str(root or ''):
                return self.catalog
            self.catalog = None
            previous = self.models; self.models = {}
            items = []
            error = None
            try:
                if root is None: raise ValueError('STUDIO_ALIGNMENT_MODELS_DIR is not configured')
                children = sorted(root.iterdir(), key=lambda p:p.name)
                for child in children:
                    if not child.is_dir(): continue
                    if not any((child/name).exists() for name in ('alignment-model.json','config.json','vocab.json','phoneme_vocab.json')): continue
                    try:
                        snapshot = model_snapshot(child)
                        identity = next((key for key,value in previous.items() if {k:v for k,v in value.items() if k not in ('id', 'label')} == snapshot), uuid.uuid4().hex)
                        snapshot = {**snapshot, 'id': identity}
                        self.models[identity] = snapshot
                        items.append({'id':identity,'name':snapshot['name'],'directory_name':child.name,
                                      'package_id': snapshot['package_id'], 'version': snapshot['version'], 'type':snapshot['type'],'status':'ready',
                                      **{key: snapshot[key] for key in CAPABILITIES}})
                    except UnsupportedModel:
                        continue
                    except (OSError, ValueError, KeyError, TypeError) as exc:
                        items.append({'id':None,'name':child.name,'type':None,'status':'invalid','reason':self.scan_error(exc, root)})
            except (OSError, ValueError) as exc:
                error = self.scan_error(exc, root)
            defaults = []
            for package in DEFAULT_PACKAGES:
                matches = [m for m in self.models.values() if m['package_id'] == package]
                matches.sort(key=lambda m: (Path(m['path']).name != STANDARD_DIRECTORIES[package], Path(m['path']).name))
                if matches: defaults.append(matches[0]['id'])
            for item in items:
                if sum(other['name'] == item['name'] for other in items) > 1:
                    item['label'] = f"{item['name']} ({item.get('directory_name', item['name'])})"
                else:
                    item['label'] = item['name']
                if item['id'] is not None:
                    self.models[item['id']]['label'] = item['label']
            self.catalog = {'directory':str(root or ''),'source':'portable' if self.package_root else 'environment', 'default_fusion_model_ids': defaults,
                            'editable':self.package_root is not None,'items':items,'error':error}
            return self.catalog

    def apply(self, path):
        if self.package_root is None: raise ValueError('服务端目录由部署配置管理')
        if path is not None:
            if not isinstance(path,str) or not Path(path).is_absolute(): raise ValueError('模型总目录必须为绝对路径')
            root = Path(path)
        else: root = self.package_root/'models'
        # Empty directories are valid; fail before persisting inaccessible paths.
        list(root.iterdir())
        with self.lock:
            current = self.settings.read()
            self.settings.patch({'alignment.models_dir':path}, current['revision'])
            return self.scan(True)

    def select(self, identity):
        self.scan()
        if identity not in self.models: raise ValueError('所选模型不可用，请刷新并重新选择')
        value = self.models[identity]
        check_snapshot(value)
        return value

    def preview(self, model, options):
        with self.lock:
            options = candidate_options(options)
            if isinstance(model, list):
                if len(model) < 2 or len(set(model)) != len(model):
                    raise ValueError('融合需要至少两个不同的对齐模型')
                if options['smart_extend'] != 'auto':
                    raise ValueError('融合使用各模型的自动延长策略')
                members = [self.select(key) for key in model]
                members.sort(key=priority)
                snapshot = {**members[0], 'members': members}
            else:
                snapshot = self.select(model)
            value = {'model':snapshot, **options}
            key = next((key for key,old in self.previews.items() if old == value), None)
            if key is None:
                key = uuid.uuid4().hex
                self.previews[key] = value
                if len(self.previews) > 64:
                    self.previews.popitem(last=False)
            else:
                self.previews.move_to_end(key)
            return key, snapshot

    def capture(self, key, options, *, vocal_result_id=None):
        value = self.previews.get(key)
        options = candidate_options(options)
        options['vocal_result_id'] = vocal_result_id
        if value is not None and value.get('vocal_result_id') != vocal_result_id:
            raise ValueError('人声结果已改变，请重新预览')
        if value is None or any(value[k] != v for k,v in options.items()):
            raise ValueError('模型或输入选项已改变，请重新预览')
        check_snapshot(value['model'])
        return value['model']
