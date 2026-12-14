"""Project-bound GAME jobs and the read-only note cache."""
import json
import logging
from typing import Literal

from fastapi import APIRouter, Depends, Query, HTTPException
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from .atomic_file import write_atomic
from .pitch_models import check_snapshot, recommended_model
from .worker_process import WorkerProcess

logger = logging.getLogger(__name__)


class PitchInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    asset_id: str = Field(min_length=1)
    vocal_result_id: str | None = Field(default=None, min_length=1)
    vocal_result_ids: list[str] | None = Field(default=None, min_length=1, max_length=2)
    model_id: str | None = None
    language: Literal['en', 'ja', 'yue', 'zh'] | None = None
    device: Literal['auto', 'cpu'] = 'auto'


def fail(code, message, status):
    raise HTTPException(status, {'code': code, 'message': message, 'retryable': False})


def cache_directory(db, pid):
    return db.paths.root / 'projects' / pid / 'pitch'


def _successful_cache_jobs(conn, pid):
    return conn.execute(
        "SELECT id,json_extract(request_json,'$.vocal_result_id') AS vocal_id "
        "FROM jobs WHERE project_id=? AND kind='pitch' AND status='succeeded' ORDER BY updated_at DESC,id DESC",
        (pid,),
    )


def load_cached_pitch(db, pid, asset_id, vocal_result_id):
    """Read the latest successful cache for an exact media binding."""
    binding = {'project_id': pid, 'asset_id': asset_id, 'vocal_result_id': vocal_result_id}
    with db.project_read(pid), db.connect() as conn:
        for job in _successful_cache_jobs(conn, pid):
            if job['vocal_id'] != vocal_result_id:
                continue
            path = cache_directory(db, pid) / (job['id'] + '.json')
            try:
                payload = json.loads(path.read_text(encoding='utf-8'))
            except (OSError, ValueError):
                return None
            if (not isinstance(payload, dict) or payload.get('binding') != binding
                    or payload.get('job_id') != job['id']
                    or not isinstance(payload.get('model_id'), str) or not payload['model_id']
                    or not isinstance(payload.get('notes'), list)):
                return None
            for note in payload['notes']:
                if (not isinstance(note, dict)
                        or type(note.get('onset_ms')) is not int or type(note.get('offset_ms')) is not int
                        or not 0 <= note['onset_ms'] < note['offset_ms']):
                    return None
            return payload
    return None


def collect_pitch(db, pid):
    with db.project_write(pid), db.connect() as conn:
        directory = cache_directory(db, pid)
        if not directory.is_dir():
            return
        kept, tracks = set(), set()
        for row in _successful_cache_jobs(conn, pid):
            file = directory / (row['id'] + '.json')
            if len(kept) < 10 and row['vocal_id'] not in tracks and file.is_file():
                kept.add(file)
                tracks.add(row['vocal_id'])
        for file in directory.iterdir():
            if file.is_file() and file not in kept:
                file.unlink(missing_ok=True)


def _presence_ranges(notes):
    ranges = []
    for note in notes:
        first = note['onset_ms'] // 10
        end = (note['offset_ms'] + 9) // 10
        if ranges and first <= ranges[-1][1]:
            ranges[-1][1] = max(ranges[-1][1], end)
        else:
            ranges.append([first, end])
    return ranges


class PitchRunner:
    def __init__(self, db, vocal_runner, models, devices, worker=None):
        self.db, self.vocal_runner, self.models, self.devices = db, vocal_runner, models, devices
        self.worker = worker or WorkerProcess('server.pitch_worker')

    def validate(self, pid, params):
        try:
            body = PitchInput.model_validate(params)
        except ValidationError as exc:
            fail('pitch_input_invalid', exc.errors()[0]['msg'], 422)

        with self.db.project_read(pid), self.db.connect() as conn:
            project = conn.execute('SELECT source_asset_id FROM projects WHERE id=?', (pid,)).fetchone()
            if project is None or project[0] != body.asset_id:
                fail('source_conflict', '源音频已改变，请重新加载项目', 409)
            ids = body.vocal_result_ids or ([body.vocal_result_id] if body.vocal_result_id else [])
            if not ids or len(set(ids)) != len(ids) or body.vocal_result_ids and body.vocal_result_id:
                fail('pitch_input_invalid', '选择不重复的人声音轨', 422)
            for rid in ids: self.ensure_vocal(pid, body.asset_id, rid)
        device = self.devices.snapshot('pitch', cpu_retry=body.device == 'cpu')['pitch']['actual']
        try:
            identity = body.model_id or self.models.resolve(device)
            if identity is None: raise ValueError('暂无就绪 GAME 模型')
            model = self.models.capture(identity)
        except (OSError, ValueError) as exc:
            fail('pitch_model_unavailable', str(exc), 422)
        if body.language and body.language not in model['languages']:
            fail('pitch_input_invalid', '模型不支持此语言', 422)
        params.update(body.model_dump(exclude={'vocal_result_ids'}), vocal_result_id=ids[0], model_id=model['id'], _pitch_model=model)
        params['pitch_track_role'] = self.vocal_runner.get(pid, ids[0])[1].get('track_role', 'vocal')
        if len(ids) > 1:
            params['_pitch_followups'] = [{**{k: v for k, v in params.items() if k != '_pitch_followups'}, 'vocal_result_id': rid, 'pitch_track_role': self.vocal_runner.get(pid, rid)[1].get('track_role', 'vocal')} for rid in ids[1:]]

    def automatic_requests(self, pid, asset_id, result):
        device = self.devices.snapshot('pitch')['pitch']['actual']
        identity = self.models.resolve(device)
        if identity is None: return []
        requests = []
        for rid in (result.get('analysis_id'), result.get('backing_analysis_id')):
            if rid:
                params = {'asset_id': asset_id, 'vocal_result_id': rid, 'model_id': identity}
                self.validate(pid, params)
                requests.append(params)
        return requests

    def ensure_vocal(self, pid, asset_id, rid):
        try:
            row, meta = self.vocal_runner.get(pid, rid)
        except KeyError:
            fail('pitch_vocal_unavailable', '选择当前源音频的可用人声结果', 422)
        if (row['status'] != 'ready' or meta['source_asset_id'] != asset_id
                or not self.vocal_runner.audio_available(pid, meta)):
            fail('pitch_vocal_unavailable', '选择当前源音频的可用人声结果', 422)

    def run(self, pid, params, jid, emit, cancelled):
        model = params['_pitch_model']
        check_snapshot(model)
        request = {'root': str(self.db.paths.root), 'project_id': pid, 'vocal_result_id': params['vocal_result_id'],
                   'directory': model['directory'], 'device': params['devices']['pitch']['actual'],
                   'language': params['language']}
        notes = self.worker.run(request, emit, cancelled)['notes']
        if cancelled():
            from .worker_process import WorkerCancelled
            raise WorkerCancelled()
        binding = {'project_id': pid, 'asset_id': params['asset_id'], 'vocal_result_id': params['vocal_result_id']}
        payload = {'schema_version': 'studio-pitch-v1', 'job_id': jid, 'binding': binding,
                   'model_id': model['id'], 'language': params['language'], 'frame_ms': 10,
                   'notes': notes, 'presence_ranges': _presence_ranges(notes)}
        write_atomic(cache_directory(self.db, pid) / f'{jid}.json',
                     json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(',', ':')).encode())
        return {'kind': 'pitch', 'binding': binding, 'note_count': len(notes),
                'model_id': model['id'], 'engine': {'device': request['device']}}

    def close(self):
        self.worker.close()


def pitch_router(db, models, devices, *, auth, project_exists):
    router = APIRouter()

    @router.get('/pitch-models')
    def catalog(refresh: bool = False, _=Depends(auth)):
        if refresh:
            devices.refresh()
        device = devices.snapshot('pitch')['pitch']
        return {**models.scan(device['actual'], refresh), 'device': device}

    @router.get('/projects/{pid}/pitch')
    def pitch(pid: str, asset_id: str, vocal_result_id: str, start_ms: int | None = Query(default=None, ge=0),
              end_ms: int | None = Query(default=None, ge=1), _=Depends(auth)):
        if (start_ms is None) != (end_ms is None) or start_ms is not None and start_ms >= end_ms:
            fail('pitch_window_invalid', '需要成对的起止时间，且结束须晚于开始', 422)
        with db.project_read(pid):
            project = project_exists(pid)
            if project['source_asset_id'] != asset_id:
                fail('source_conflict', '源音频已改变，请重新加载项目', 409)
            payload = load_cached_pitch(db, pid, asset_id, vocal_result_id)
            if payload is None:
                fail('pitch_not_available', '此人声音轨暂无已完成的音符分析', 404)
        if start_ms is not None:
            payload['notes'] = [note for note in payload['notes']
                                if note['onset_ms'] < end_ms and note['offset_ms'] > start_ms]
            first, last = start_ms // payload['frame_ms'], (end_ms + payload['frame_ms'] - 1) // payload['frame_ms']
            payload['presence_ranges'] = [[max(lo, first), min(hi, last)] for lo, hi in payload['presence_ranges']
                                          if lo < last and hi > first]
        return payload

    return router
