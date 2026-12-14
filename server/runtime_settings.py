"""Library identity and field-level portable preferences, outside project history."""
import json
import math
import re
import threading
import uuid
from pathlib import Path
from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, ConfigDict
from .atomic_file import write_atomic

UI_LANGUAGES = {language['id'] for language in json.loads(Path(__file__).with_name('ui_languages.json').read_text(encoding='utf-8')) if language['complete']}

PREFERENCE_KEYS = {
    'studio:auto-analyze-pitch', 'studio:pitch-model',
    'studio:vocal-model', 'studio:editor-display', 'studio:background-skip-alignment', 'studio:background-skip-sync',
    'studio:convert-particles', 'studio:kana-highlight', 'studio:alignment-defaults', 'studio:alignment-model',
    'studio:karaoke-preview-auto-scroll', 'studio:preview-translation', 'studio:preview-romanization', 'studio:preview-hide', 'studio:preview-fade',
    'lazulite-editor-theme', 'lazulite-shortcuts',
    'lazulite-editor-columns', 'studio.playback-rate',
    'studio:sync-style', 'studio:sync-mode', 'studio:sync-offset',
    'studio:timeline-track-order', 'studio:timeline-pitch-view',
    'studio:timeline-layers', 'studio:staging-ignored-characters',
    'studio:timeline-default-beat-subdivision', 'studio:timeline-snap-tolerance-ms', 'studio:timeline-snap-anchors',
    'studio:timeline-swap-wheel', 'studio:timeline-swap-boundary-drag', 'studio:timeline-auto-expand', 'studio:spectrum-height',
    'studio:reading-dictionary', 'studio:ui-language', 'studio:quick-split',
}
PROJECT_KEY = re.compile(r'^(?:lazulite-romanization-mode|studio:sync-offset|studio:download|studio:packaging|studio:workspace-mode):project:([a-zA-Z0-9_-]+)$')


def allowed_key(key):
    return key in PREFERENCE_KEYS or PROJECT_KEY.fullmatch(key) is not None or key in {'device.compute', 'port', 'alignment.models_dir', 'vocal.models_dir', 'pitch.models_dir'}


class SettingsConflict(Exception):
    pass


class RuntimeSettings:
    def __init__(self, path: Path):
        self.path = path
        self.lock = threading.RLock()
        if not path.exists():
            self._write({'version': 1, 'library_id': uuid.uuid4().hex, 'revision': 0, 'values': {}})
        self.read()

    def _write(self, value):
        write_atomic(self.path, json.dumps(value, ensure_ascii=False, indent=2).encode())

    def read(self):
        with self.lock:
            value = json.loads(self.path.read_text(encoding='utf-8'))
            if value.get('version') != 1 or not re.fullmatch('[0-9a-f]{32}', value.get('library_id', '')):
                raise ValueError('偏好文件版本或资料库身份无效，请恢复 settings.json 备份')
            value['values'] = {key: entry for key, entry in value['values'].items() if allowed_key(key)}
            return {key: value[key] for key in ('version', 'library_id', 'revision', 'values')}

    def patch(self, changes, revision):
        with self.lock:
            current = self.read()
            if revision != current['revision']:
                raise SettingsConflict()
            if not isinstance(changes, dict) or len(changes) > 1024:
                raise ValueError('偏好字段无效')
            for key, value in changes.items():
                if not allowed_key(key): raise ValueError('不支持的偏好字段')
                if value is not None and (not isinstance(value, str) or len(value) > 16384): raise ValueError('偏好值无效')
                if value is not None and key in {'studio:auto-analyze-pitch', 'studio:background-skip-alignment', 'studio:background-skip-sync', 'studio:convert-particles', 'studio:karaoke-preview-auto-scroll', 'studio:preview-translation', 'studio:preview-romanization', 'studio:preview-hide', 'studio:timeline-swap-wheel', 'studio:timeline-swap-boundary-drag'} and value not in {'true', 'false'}:
                    raise ValueError('设置值必须为布尔值')
                if value is not None and key == 'studio:pitch-model' and value not in {'auto', 'small', 'medium', 'large', 'GAME-1.0-small', 'GAME-1.0-medium', 'GAME-1.0-large'}:
                    raise ValueError('音符模型档位无效')
                if value is not None and key == 'studio:preview-fade' and not 0.05 <= float(value) <= 1.5:
                    raise ValueError('渐变宽度必须在 0.05 到 1.5 之间')
                if value is not None and key == 'studio:timeline-auto-expand' and value not in {'always', 'follow', 'off'}:
                    raise ValueError('活动行自动展开模式无效')
                if value is not None and key == 'studio:spectrum-height' and (not value.isascii() or not value.isdecimal() or not 36 <= int(value) <= 216):
                    raise ValueError('频谱图高度必须为 36–216 px 的整数')
                if value is not None and key == 'studio:timeline-layers':
                    layers = json.loads(value)
                    if not isinstance(layers, dict) or set(layers) - {'expanded', 'line', 'word', 'ruby', 'romanization', 'gap', 'karaoke', 'wave', 'spectrum', 'energy', 'segments', 'staging', 'beat', 'pitch'} or any(type(v) is not bool for v in layers.values()):
                        raise ValueError('时间轴图层偏好无效')
                if value is not None and key == 'studio:timeline-track-order':
                    order = json.loads(value)
                    ids = {'wave','energy','segments','karaoke','line','expanded','gap','staging','pitch','spectrum'}
                    if not isinstance(order, list) or len(order) != len(ids) or any(not isinstance(item, str) for item in order) or set(order) != ids:
                        raise ValueError('轨道顺序需要全部轨道且不可重复')
                if value is not None and key == 'studio:timeline-pitch-view' and value not in {'collapsed', 'expanded'}:
                    raise ValueError('音符视图无效')
                if value is not None and key == 'studio:timeline-default-beat-subdivision' and value not in {'1/4', '1/8', '1/16'}:
                    raise ValueError('节拍网格细分无效')
                if value is not None and key == 'studio:timeline-snap-tolerance-ms' and (not value.isdecimal() or not 0 <= int(value) <= 250):
                    raise ValueError('吸附容差应为 0–250 毫秒整数')
                if value is not None and key == 'studio:timeline-snap-anchors':
                    anchors = json.loads(value)
                    if not isinstance(anchors, dict) or set(anchors) - {'beat', 'note'} or any(type(enabled) is not bool for enabled in anchors.values()):
                        raise ValueError('吸附锚点偏好无效')
                if value is not None and key == 'studio:quick-split':
                    options = json.loads(value)
                    flags = {'splitCjk', 'japaneseMora'}
                    enums = {
                        'western': {'word', 'syllable'},
                        'language': {'en-us', 'de', 'fr', 'es', 'id', 'it', 'pt', 'ru'},
                        'punctuation': {'merge', 'separate'},
                        'whitespace': {'separate', 'previous', 'next'},
                    }
                    if not isinstance(options, dict) or set(options) - (flags | enums.keys() | {'punctuationWeight', 'ignore', 'rules'}):
                        raise ValueError('快捷拆分默认参数必须为有效的 JSON 对象')
                    if any(type(v) is not bool for k, v in options.items() if k in flags):
                        raise ValueError('快捷拆分开关必须为布尔值')
                    if any(not isinstance(options[k], str) or options[k] not in allowed for k, allowed in enums.items() if k in options):
                        raise ValueError('快捷拆分模式或语言无效')
                    weight = options.get('punctuationWeight', 0.2)
                    if type(weight) not in (int, float) or not math.isfinite(weight) or weight < 0:
                        raise ValueError('标点权重必须为非负有限数值')
                    ignored, rules = options.get('ignore', []), options.get('rules', [])
                    if not isinstance(ignored, list) or any(not isinstance(term, str) for term in ignored):
                        raise ValueError('快捷拆分忽略词必须为字符串列表')
                    if not isinstance(rules, list) or any(
                        not isinstance(rule, dict) or set(rule) != {'source', 'parts'}
                        or not isinstance(rule['source'], str) or not rule['source']
                        or not isinstance(rule['parts'], list) or len(rule['parts']) < 2
                        or any(not isinstance(part, str) or not part for part in rule['parts'])
                        or ''.join(rule['parts']) != rule['source']
                        for rule in rules
                    ):
                        raise ValueError('快捷拆分规则需要原文及可还原原文的拆分片段')
                if value is not None and key == 'studio:alignment-defaults':
                    defaults = json.loads(value)
                    flags = {'crop_vocals', 'normalize_input', 'strip_tone_digits', 'use_hints', 'line_blank', 'rest_blank', 'rest_token', 'clear_unmatched', 'merge_short_gaps'}
                    if not isinstance(defaults, dict) or set(defaults) - (flags | {'gap_threshold_ms', 'audio_source','smart_extend'}) or any(type(v) is not bool for k, v in defaults.items() if k in flags):
                        raise ValueError('对齐默认参数无效')
                    if defaults.get('smart_extend', 'auto') not in ('auto', 'on', 'off'):
                        raise ValueError('智能延长默认值无效')
                    if defaults.get('audio_source', 'vocals') not in {'vocals', 'original'}: raise ValueError('对齐音频来源无效')
                    threshold = defaults.get('gap_threshold_ms', 500)
                    if type(threshold) is not int or not 0 < threshold <= 9007199254740991:
                        raise ValueError('行内空隙阈值必须为正的安全整数毫秒')
                if value is not None and key == 'studio:alignment-model':
                    model = json.loads(value)
                    if not isinstance(model, dict) or set(model) != {'name', 'type'} or not all(isinstance(v, str) and v for v in model.values()) or model['name'] in {'.', '..'} or '/' in model['name'] or '\\' in model['name']:
                        raise ValueError('默认模型需要子目录名和模型类型')
                if key == 'studio:ui-language' and value not in UI_LANGUAGES: raise ValueError('界面语言未注册')
                if key.startswith('device.') and value not in {'auto', 'cpu'}: raise ValueError('设备只能选择自动或 CPU')
                if key == 'studio:vocal-model' and value not in {'demucs', 'bs-karaoke'}: raise ValueError('人声模型无效')
                if key == 'studio:sync-style' and value not in {'sug', 'amll'}: raise ValueError('打轴风格无效')
                if key == 'studio:editor-display' and value not in {'simple', 'advanced'}: raise ValueError('编辑显示模式无效')
                if key in {'alignment.models_dir', 'vocal.models_dir', 'pitch.models_dir'} and value is not None:
                    if not Path(value).is_absolute(): raise ValueError('模型总目录必须为绝对路径')
                    list(Path(value).iterdir())
                if key == 'port' and (not value or not value.isdecimal() or not 1024 <= int(value) <= 65535): raise ValueError('端口范围为 1024–65535')
            for key, value in changes.items():
                if value is None: current['values'].pop(key, None)
                else: current['values'][key] = value
            current['revision'] += 1
            self._write(current)
            return current

    def delete_project(self, pid):
        with self.lock:
            current = self.read()
            keys = {k: None for k in current['values'] if (m := PROJECT_KEY.fullmatch(k)) and m[1] == pid}
            if keys: self.patch(keys, current['revision'])


class PreferencePatch(BaseModel):
    model_config = ConfigDict(extra='forbid')
    changes: dict[str, str | None]


def settings_router(settings, *, auth, write, on_change=None, patch_guard=None):
    from fastapi.responses import JSONResponse
    router = APIRouter()
    def response(value):
        return JSONResponse(value, headers={'ETag': f'"{value["revision"]}"', 'Cache-Control': 'no-store'})

    @router.get('/settings')
    def get_settings(_=Depends(auth)):
        return response(settings.read())

    @router.patch('/settings')
    def patch_settings(body: PreferencePatch, if_match: str = Header(), _=Depends(write)):
        try:
            if not re.fullmatch(r'"\d+"', if_match): raise ValueError('需要偏好版本 ETag')
            from contextlib import nullcontext
            with patch_guard(body.changes) if patch_guard is not None else nullcontext():
                updated = settings.patch(body.changes, int(if_match.strip('"')))
            if on_change is not None:
                on_change()
            return response(updated)
        except SettingsConflict:
            raise HTTPException(409, {'code': 'settings_conflict', 'message': '偏好已在另一页面修改，请刷新后重试', 'retryable': True})
        except ValueError as exc:
            raise HTTPException(422, str(exc))
    return router
