"""Global alignment orchestration; model work always runs outside the API process."""
import os
from pathlib import Path
from dataclasses import asdict
from .runtime_devices import DeviceFailure, device_failure
from .vocals import VocalCancelled
from .worker_process import WorkerProcess
from .project_document import load_project
from .audio_boundaries import source_duration, intersect_segments
from .alignment_projection import project_alignment, build_alignment_projection, alignment_envelope


def alignment_unavailable():
    from importlib.util import find_spec
    if any(find_spec(name) is None for name in ('torch', 'torchaudio', 'transformers', 'uroman', 'soundfile')): return {'code':'dependencies_missing','message':'Alignment model dependencies are missing'}
    return None


class AlignmentRevisionMismatchError(ValueError):
    def __init__(self, expected_revision, current_revision):
        self.expected_revision = expected_revision
        self.current_revision = current_revision
        super().__init__('当前项目修订与提交修订不一致，请重新读取项目并执行 preview_alignment 后再提交')


class AlignmentRunner:
    def __init__(self, db, root, models=None, particle_analyzer=None):
        self.db, self.root = db, Path(root)
        self.models = models
        self.particle_analyzer = particle_analyzer
        self.worker = WorkerProcess(module='server.alignment_worker')

    def close(self): self.worker.close()

    def snapshot(self, pid, revision):
        with self.db.project_read(pid):
            with self.db.connect() as c:
                current = c.execute('SELECT source_asset_id,current_revision FROM projects WHERE id=?', (pid,)).fetchone()
                if not current: raise ValueError('项目不存在')
                if current['current_revision'] != revision:
                    raise AlignmentRevisionMismatchError(revision, current['current_revision'])
                row = c.execute('SELECT project_path FROM revisions WHERE id=? AND project_id=?', (revision,pid)).fetchone()
                if not current['source_asset_id']: raise ValueError('请先上传源音频')
                path = self.db.paths.resolve(row[0])
            return load_project(path), current['source_asset_id']

    def validate(self, pid, params):
        from .alignment_models import reading_options, resolve_smart_extend
        params.setdefault('normalize_input', True)
        params.setdefault('smart_extend', 'auto')
        flags = {'use_hints', 'line_blank', 'rest_blank', 'rest_token', 'clear_unmatched',
                 'merge_short_gaps', 'normalize_input', 'strip_tone_digits', 'convert_particles'}
        expected = flags | {'revision', 'model_preview', 'smart_extend', 'gap_threshold_ms'}
        if (set(params) - {'audio_source', 'crop_vocals', 'scope_ids', 'scope_envelope_ids', 'vocal_result_id', 'line_role'} != expected
                or not isinstance(params['revision'], str) or any(type(params[k]) is not bool for k in flags)
                or params['smart_extend'] not in ('auto', 'on', 'off')):
            raise ValueError('自动对齐参数无效，智能延长接受 auto、on 或 off')
        if type(params['gap_threshold_ms']) is not int or not 0 < params['gap_threshold_ms'] <= 9007199254740991:
            raise ValueError('行内空隙阈值必须为正的安全整数毫秒')
        if not params['merge_short_gaps']:
            params['gap_threshold_ms'] = 500
        params.setdefault('audio_source', 'vocals')
        params.setdefault('crop_vocals', True)
        params.setdefault('scope_ids', None)
        params.setdefault('line_role', 'all')
        if params['audio_source'] not in ('vocals', 'original') or type(params['crop_vocals']) is not bool: raise ValueError('音频来源或人声片段裁切选项无效')
        if params['scope_ids'] is not None and (not isinstance(params['scope_ids'], list) or any(not isinstance(value, str) for value in params['scope_ids'])): raise ValueError('局部对齐范围无效')
        if params.get('scope_envelope_ids') is not None and not params['scope_ids']: raise ValueError('局部对齐包络需要读音范围')
        if params.get('vocal_result_id') is not None and (not isinstance(params['vocal_result_id'], str) or not params['vocal_result_id'] or params['audio_source'] != 'vocals'):
            raise ValueError('指定人声结果需要有效 ID 与人声音频来源')
        snapshot, asset = self.snapshot(pid, params['revision'])
        if params.get('vocal_result_id'):
            self.validate_vocal(pid, params['vocal_result_id'], asset)
        if not isinstance(params['model_preview'], str): raise ValueError('需要有效模型预览')
        from .alignment_models import FROZEN_DEFAULTS
        model = self.models.capture(params['model_preview'],
            {**{k:params[k] for k in ('normalize_input','strip_tone_digits','convert_particles','smart_extend','revision','scope_ids','line_role')},
             **{k:params.get(k, default) for k,default in FROZEN_DEFAULTS.items()}}, vocal_result_id=params.get('vocal_result_id'))
        if 'members' in model and params['audio_source'] != 'vocals':
            raise ValueError('多模型融合需要使用分离人声')
        effective = reading_options(params, model)
        projection = project_alignment(snapshot, params['use_hints'], model=model, scope_ids=params['scope_ids'], line_role=params['line_role'],
                                       particle_analyzer=self.particle_analyzer, **effective)
        if params['scope_ids'] is not None: alignment_envelope(snapshot, params['scope_ids'], params.get('scope_envelope_ids'))
        params['_model'] = model
        if 'members' not in model:
            params.update(effective)
        params['smart_extend_applied'] = resolve_smart_extend(params['smart_extend'], model)
        if not projection['summary']['line_count']: raise ValueError('没有未跳过的歌词行')
        if not projection['summary']['emitting_count']: raise ValueError('没有可用读音，无法计算')
        reason = alignment_unavailable()
        if reason: raise ValueError(reason['message'])
        params['asset_id'] = asset
        return snapshot

    def validate_vocal(self, pid, result_id, asset):
        from .vocals import VocalRunner
        vocal = VocalRunner(self.db, self.root, cleanup=False)
        try: row, metadata = vocal.get(pid, result_id)
        except KeyError: raise ValueError('指定的人声结果不存在')
        if row['status'] != 'ready' or metadata['source_asset_id'] != asset or not vocal.audio_available(pid, metadata):
            raise ValueError('指定的人声结果未就绪或不属于当前源音频')

    def run(self, pid, asset_path, params, jid, emit, cancelled):
        return self.worker.run({'database': str(Path(self.db.path).resolve()), 'root': str(self.root.resolve()),
            'project_id': pid, 'asset_path': str(Path(asset_path).resolve()), 'params': params, 'job_id': jid}, emit, cancelled)


def run_alignment(request, emit, cancelled):
    from .studio.media_lifetime import MediaLifetime
    media_lifetime = MediaLifetime(Path(request['root']))
    with media_lifetime.use(request['project_id']):
        return _run_alignment(request, emit, cancelled, media_lifetime)


def _run_alignment(request, emit, cancelled, media_lifetime):
    from lazulite.models.audio import AudioBuffer, VocalSegment, VocalAnalysis
    from lazulite.audio.preparation import prepare_existing_vocals
    from lazulite.models.japanese import JapaneseAlignmentRequest
    from lazulite.alignment.japanese.run import compute_acoustics, decode_japanese, finalize_japanese
    from lazulite.alignment.japanese.run import JapaneseConfig
    from lazulite.alignment.japanese.backend import open_backend
    from .alignment_models import check_snapshot
    from .db import Database
    from .vocals import VocalRunner
    db = Database(request['database']); root = Path(request['root']); pid = request['project_id']; params = request['params']
    runner = AlignmentRunner(db, root)
    snapshot, asset = runner.snapshot(pid, params['revision'])
    if asset != params['asset_id']: raise ValueError('源音频已改变，请重新运行')
    duration_ms = source_duration(db, pid, asset)
    if cancelled(): raise VocalCancelled()
    check_snapshot(params['_model'])
    from .alignment_models import reading_options
    primary = params['_model']
    primary_projection = build_alignment_projection(snapshot, params['use_hints'], model=primary, scope_ids=params.get('scope_ids'), line_role=params.get('line_role', 'all'), **reading_options(params, primary))
    vocal = VocalRunner(db, root, cleanup=False, media_lifetime=media_lifetime)
    acoustics = snapshot['acoustics']; new_acoustics = None
    selected_id = params.get('vocal_result_id') or acoustics['analysisId']
    segments_key = 'backingSegments' if selected_id and selected_id == acoustics['backingAnalysisId'] else 'segments'
    selected_segments = acoustics[segments_key] if not params.get('vocal_result_id') or selected_id in (acoustics['analysisId'], acoustics['backingAnalysisId']) else []
    needs_vocal = params['audio_source'] == 'vocals' or params['crop_vocals'] and not selected_segments
    metadata = None
    automatic_normalization = {'clipped':0, 'dropped':0}
    if needs_vocal:
        if selected_id:
            row, metadata = vocal.get(pid, selected_id)
            if row['status'] != 'ready' or metadata['source_asset_id'] != asset or params['audio_source'] == 'vocals' and not vocal.audio_available(pid, metadata):
                raise ValueError('现有人工片段无法匹配完整人声，请先检查音频处理')
        else:
            if acoustics['segments']: raise ValueError('现有片段没有可匹配的人声资源')
            result = vocal.run_in_process(pid, Path(request['asset_path']), {**{k:v for k,v in params.items() if k in {'_vocal_model', '_reuse_vocal_id'}}, 'asset_id': asset, 'model_name': params.get('_vocal_model', {}).get('name', 'htdemucs'), 'device': params.get('devices', {}).get('vocal', {}).get('actual', os.getenv('STUDIO_COMPUTE_DEVICE','cpu'))}, request['job_id'], emit, cancelled)
            _, metadata = vocal.get(pid, result['analysis_id'])
            normalized, _ = intersect_segments(metadata['segments'], duration_ms)
            new_acoustics = {**acoustics, 'analysisId': metadata['id'], 'segments': normalized}
    if cancelled(): raise VocalCancelled()
    if params['audio_source'] == 'original':
        from lazulite.audio.io import decode_native_audio
        audio = decode_native_audio(request['asset_path'])
    else:
        samples, rate = vocal.resolve_vocal_audio(pid, metadata)
        audio = AudioBuffer(samples.T, rate, metadata['audio_result_id'])
    lower, upper = alignment_envelope(snapshot, params['scope_ids'], params.get('scope_envelope_ids')) if params.get('scope_ids') is not None else (0, duration_ms)
    vocal_rows, normalization = intersect_segments(selected_segments or (metadata['segments'] if metadata else []), duration_ms)
    if params['crop_vocals']:
        rows, automatic_normalization = vocal_rows, normalization
    else:
        rows = [{'id':'alignment-range','beginMs':lower,'endMs':upper}]
    rows = [{**row,'beginMs':max(row['beginMs'],lower),'endMs':min(row['endMs'],upper)} for row in rows]
    def segments(rows):
        return tuple(VocalSegment(s['id'], None, max(0,s['beginMs']/1000), min(s['endMs']/1000,audio.duration), max(0,s['beginMs']/1000), min(s['endMs']/1000,audio.duration), None, None) for s in rows if max(0,s['beginMs']/1000) < min(s['endMs']/1000,audio.duration))
    selected = segments(rows)
    automatic = VocalAnalysis(audio.source_id, selected)
    prepared = prepare_existing_vocals(audio, original_id=asset,
        analysis=automatic, analysis_description={'configuration': metadata['analysis_config'] if metadata else {}, 'reference':'full_scale'},
        segments=selected, separation=metadata['model'] if metadata else None)
    if not prepared.segments: raise ValueError('没有可用人声片段')
    from .alignment_postprocessing import object_timings, non_silent_ends
    from .pitch import load_cached_pitch
    notes = None
    smart_extend_meta = {'applied': params['smart_extend_applied'], 'source': 'off',
                         'pitch_job_id': None, 'pitch_model_id': None, 'fallback_reason': None}
    if params['smart_extend_applied'] or 'members' in params['_model']:
        smart_extend_meta['source'] = 'rms_fallback'
        if params['audio_source'] != 'vocals' or metadata is None:
            smart_extend_meta['fallback_reason'] = 'original_audio'
        else:
            pitch = load_cached_pitch(db, pid, asset, metadata['id'])
            if pitch is None:
                smart_extend_meta['fallback_reason'] = 'pitch_not_available'
            else:
                smart_extend_meta.update(pitch_job_id=pitch['job_id'], pitch_model_id=pitch['model_id'])
                if pitch['notes']:
                    notes = pitch['notes']
                    smart_extend_meta['source'] = 'game_chain'
                else:
                    smart_extend_meta['fallback_reason'] = 'pitch_empty'
    if not params['smart_extend_applied']:
        smart_extend_meta = {'applied': False, 'source': 'off', 'pitch_job_id': None, 'pitch_model_id': None, 'fallback_reason': None}
    silence_ends = non_silent_ends(audio) if params['smart_extend_applied'] else None

    # Run in reverse priority order so only the primary model's CTC evidence is retained.
    predictions = {}
    member_extensions = {}
    members = primary.get('members', [primary])
    for model in reversed(members):
        if cancelled(): raise VocalCancelled()
        member_reading = reading_options(params, model)
        if model is not members[0]:
            projection = build_alignment_projection(snapshot, params['use_hints'], model=model,
                scope_ids=params.get('scope_ids'), line_role=params.get('line_role','all'),
                **member_reading)
        else:
            projection = primary_projection
        backend = open_backend(model['path'], device=params.get('devices', {}).get('alignment', {}).get('actual', os.getenv('STUDIO_COMPUTE_DEVICE','cpu')))
        try:
            config = JapaneseConfig(hint_mode='auto' if params['use_hints'] else 'off',
                                    latin_normalize=member_reading['normalize_input'],
                                    strip_tone_digits=member_reading['strip_tone_digits'],
                                    **{k:params[k] for k in ('line_blank', 'rest_blank', 'rest_token')})
            events = lambda event: emit('stage', event.stage)
            acoustic = compute_acoustics(prepared, backend=backend, include_activity=config.rest_blank or config.rest_token,
                                         cancel=cancelled, event_sink=events)
            decoded = decode_japanese(acoustic, JapaneseAlignmentRequest.from_dict(projection['request']), config=config,
                                      prepared=prepared, cancel=cancelled, event_sink=events)
            result = finalize_japanese(decoded, completion=config.completion, cancel=cancelled, event_sink=events)
        except RuntimeError as exc:
            device = params.get('devices', {}).get('alignment', {}).get('actual', os.getenv('STUDIO_COMPUTE_DEVICE','cpu'))
            if device_failure(exc, device): raise DeviceFailure('alignment', device) from exc
            raise
        finally:
            backend.close()
        if cancelled(): raise VocalCancelled()
        if result.status == 'unresolved': raise ValueError('无法计算对齐：' + ', '.join(issue.code for issue in result.issues))
        expected = [(m['unit_id'],m['line_id']) for m in projection['mapping']]
        if [(u.unit_id,u.line_id) for u in result.units] != expected:
            raise ValueError('对齐结果与完整投影目标不匹配')
        identity = model.get('id', model['name'])
        applied = model['recommended_smart_extend'] if 'members' in primary else params['smart_extend_applied']
        object_sources = {}
        predictions[identity] = object_timings(
            result, projection['mapping'], audio,
            applied, segments=prepared.segments, notes=notes,
            silence_ends=silence_ends, extension_report=object_sources)
        member_extensions[identity] = (
            {**smart_extend_meta, 'applied': True, 'objects': object_sources}
            if applied
            else {'applied': False, 'source': 'off', 'pitch_job_id': None, 'pitch_model_id': None, 'fallback_reason': None, 'objects': object_sources}
        )
        if model is not members[0]:
            del acoustic, decoded, result
    timings = predictions[primary.get('id', primary['name'])]
    extra = {}
    if 'members' in primary:
        from .alignment_fusion import combine
        interpolation_segments = None
        if not params['crop_vocals']:
            interpolation_segments = [
                (max(lower, row['beginMs']), min(upper, row['endMs']))
                for row in vocal_rows if row['beginMs'] < upper and lower < row['endMs']
            ]
        timings, review = combine(snapshot, projection, dict(reversed(predictions.items())), prepared.segments,
                                  notes, interpolation_segments=interpolation_segments)
        extra = {'fusion_models':list(reversed(predictions)), 'fusion_review':review,
                 'fusion_members': [{'id': m.get('id', m['name']), 'name': m['name'], 'type': m['type'],
                                     'label': m.get('label', m['name']),
                                     'smart_extend': member_extensions[m.get('id', m['name'])]} for m in members]}
    # Execution metadata must not persist the installation path of the model.
    result_data = asdict(result)
    backend_info = result_data.get('execution', {}).get('backend', {})
    backend_info.pop('model_path', None)
    backend_info['model_name'] = params['_model']['name']
    from .alignment_phonetics import persist_phonetics
    with db.project_read(pid):
        with db.connect() as c:
            current = c.execute('SELECT source_asset_id,current_revision FROM projects WHERE id=?', (pid,)).fetchone()
        if not current or current['current_revision'] != params['revision'] or current['source_asset_id'] != asset:
            raise ValueError('项目版本已改变，请重新运行')
        if cancelled(): raise VocalCancelled()
        persist_phonetics(root, pid, request['job_id'], acoustic, decoded, result, snapshot)
    return {'kind':'alignment', **extra, 'smart_extend':smart_extend_meta, 'selection':params.get('scope_ids'), 'line_role':params.get('line_role', 'all'), 'vocal_result_id': metadata['id'] if metadata and params['audio_source'] == 'vocals' else None, 'vocal_segments': vocal_rows if metadata else None, 'object_timings':timings, 'alignment':result_data, 'mapping':projection['mapping'], 'scope':projection['scope'], 'acoustics':new_acoustics, 'normalization':automatic_normalization, 'summary':projection['summary']}
