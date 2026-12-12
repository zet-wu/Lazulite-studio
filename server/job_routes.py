"""HTTP adapter for the durable JobService; app.py supplies auth and ownership."""
from __future__ import annotations
import json
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from .alignment_phonetics import PhoneticsQuery, inspect_phonetics
from .jobs import JobSourceChanged, ProjectJobBusy

from typing import Literal

class JobParams(BaseModel):
    params: dict = {}

class CpuRetry(BaseModel):
    revision: str | None = None

class JobAcknowledge(BaseModel):
    state: Literal["applied", "dismissed"]

def create_task(service, project_id, kind, params, *, idem_key, subject):
    try:
        followups = params.pop('_pitch_followups', [])
        if followups:
            return service.create_pitch_batch(project_id, [params, *followups], idem_key=idem_key, subject=subject or 'local')
        return service.create(project_id, kind, params, idem_key=idem_key, subject=subject or 'local')
    except ProjectJobBusy as exc:
        raise HTTPException(409, {'code': 'project_busy', 'message': str(exc), 'retryable': True}) from exc
    except JobSourceChanged as exc:
        raise HTTPException(409, {'code': 'source_conflict', 'message': str(exc), 'retryable': False}) from exc
    except ValueError as exc:
        raise HTTPException(409, {'code': 'idempotency_mismatch', 'message': str(exc), 'retryable': False}) from exc

def create_job_router(service, project_exists, *, auth_dependency=None, write_dependency=None, validate_request=None):
    router=APIRouter()
    read_dependencies = []
    if auth_dependency is not None:
        read_dependencies.append(Depends(auth_dependency))
    write_dependencies = list(read_dependencies)
    if write_dependency is not None:
        write_dependencies.append(Depends(write_dependency))
    read_auth = {"dependencies": read_dependencies}
    write_auth = {"dependencies": write_dependencies}
    def public_job(item):
        request = item['request']
        public = {k:v for k,v in request.items() if not k.startswith('_')}
        public['reused_vocal'] = bool(request.get('_reuse_vocal_id') or request.get('_has_vocal'))
        public['model'] = {kind: {key: model[key] for key in ('id', 'name', 'type') if key in model}
                           for kind, model in (('alignment', request.get('_model')), ('vocal', request.get('_vocal_model')),
                                               ('pitch', request.get('_pitch_model')), *request.get('_backing_models', {}).items()) if model} or None
        if (request.get('_model') or {}).get('members'):
            public['model']['alignment'] = {'type':'fusion', 'members':[m['name'] for m in request['_model']['members']]}
        return {**item, 'request': public}
    def check_project(pid):
        if not project_exists(pid): raise HTTPException(404, {"code":"project_not_found","message":"project not found","retryable":False})
    @router.post("/projects/{pid}/jobs/{kind}", status_code=202, **read_auth)
    def create_kind(pid: str, kind: str, body: JobParams, request: Request, subject=Depends(write_dependency) if write_dependency else None):
        check_project(pid)
        # A repeated client intent resolves to its original task, before any
        # current model, device or resource settings are consulted.
        incoming = dict(body.params)
        idem_key = request.headers.get('idempotency-key')
        if kind in {'alignment','vocal','pitch'} and idem_key:
            with service.db.connect() as c:
                previous = c.execute(
                    'SELECT j.*, i.request_hash FROM job_idempotency i JOIN jobs j ON j.id=i.job_id WHERE i.project_id=? AND i.idem_key=?',
                    (pid, idem_key),
                ).fetchone()
            if previous:
                old = service._job(previous)
                owner, previous_kind, _ = json.loads(previous['request_hash'])
                if owner != (subject or 'local') or previous_kind != kind or incoming != old['request'].get('_client_params'):
                    raise HTTPException(409, 'idempotency key was used for another request')
                if kind == 'alignment':
                    from .alignment_models import check_snapshot
                    try: check_snapshot(old['request']['_model'])
                    except ValueError as exc: raise HTTPException(409, str(exc))
                return public_job(old)
        if validate_request:
            validate_request(pid, kind, body.params)
        if kind in {'alignment','vocal','pitch'}: body.params['_client_params'] = incoming
        return public_job(create_task(service, pid, kind, body.params, idem_key=idem_key, subject=subject))
    @router.get("/projects/{pid}/jobs", **read_auth)
    def list_jobs(pid: str, limit: int=50):
        check_project(pid)
        return {"schema_version":"studio-job-list-v1","items":[public_job(j) for j in service.list(pid, max(1,min(limit,100)))]}
    def owned(jid):
        item=service.get(jid)
        if not item: raise HTTPException(404, {"code":"job_not_found","message":"job not found","retryable":False})
        return item
    @router.post('/jobs/{jid}/retry-cpu', status_code=202, **read_auth)
    def retry_cpu(jid: str, body: CpuRetry, request: Request, subject=Depends(write_dependency) if write_dependency else None):
        old = owned(jid)
        def reject(code, reason, message):
            raise HTTPException(409, {'code': code, 'message': message, 'retryable': False,
                                     'reason': reason, 'params': {'kind': old['kind'], 'status': old['status']}})
        if old['kind'] not in {'vocal','alignment','pitch'}:
            reject('cpu_retry_unsupported_kind', 'unsupported_kind', '此任务类别不支持 CPU 重试')
        if old['status'] != 'failed':
            reject('job_not_failed', 'job_not_failed', f"当前任务状态为 {old['status']}，仅失败任务支持 CPU 重试")
        if not (old.get('error') or {}).get('cpu_retry'):
            reject('cpu_retry_not_available', 'cpu_retry_not_available', '此失败不支持 CPU 重试，请按错误说明处理')
        params = old['request']
        revision = params.get('revision', params.get('bound_revision'))
        with service.db.connect() as c:
            project = c.execute('SELECT current_revision,source_asset_id FROM projects WHERE id=?', (old['project_id'],)).fetchone()
        if (not project or project[1] != params['asset_id'] or
                old['kind'] != 'pitch' and (project[0] != revision or body.revision != revision)):
            raise HTTPException(409, '项目版本或源音频已改变，请重新发起任务')
        if old['kind'] == 'alignment':
            if 'normalize_input' not in params:
                reject('alignment_input_version_changed', 'input_version_changed', '对齐输入规则已更新，请重新预览并发起任务')
            from .alignment_models import check_snapshot
            try: check_snapshot(params['_model'])
            except ValueError as exc: raise HTTPException(409, str(exc))
        if old['kind'] == 'pitch':
            from .pitch_models import check_snapshot
            try: check_snapshot(params['_pitch_model'])
            except ValueError as exc: raise HTTPException(409, str(exc))
            service.pitch_runner.ensure_vocal(old['project_id'], params['asset_id'], params['vocal_result_id'])
        fresh = {k:v for k,v in params.items() if k not in {'devices','cpu_retry','retry_of'}}
        if fresh.get('_vocal_model'):
            from .vocal_models import check_snapshot as check_vocal_snapshot
            try: check_vocal_snapshot(fresh['_vocal_model'])
            except ValueError as exc: raise HTTPException(409, str(exc))
        fresh['cpu_retry'] = True
        fresh['retry_of'] = jid
        return public_job(create_task(service, old['project_id'], old['kind'], fresh,
                                      idem_key=request.headers.get('idempotency-key'), subject=subject))
    @router.get("/jobs/{jid}", **read_auth)
    def get(jid): return public_job(owned(jid))
    @router.post('/jobs/{jid}/phonetics', **read_auth)
    def phonetics(jid: str, body: PhoneticsQuery):
        return inspect_phonetics(service.db, owned(jid), body)
    @router.post("/jobs/{jid}/cancel", **write_auth)
    def cancel(jid): owned(jid); return public_job(service.cancel(jid))
    @router.post("/jobs/{jid}/acknowledge", **write_auth)
    def acknowledge(jid: str, body: JobAcknowledge):
        owned(jid)
        return public_job(service.acknowledge(jid, body.state))
    @router.get("/jobs/{jid}/result", **read_auth)
    def result(jid, fusion_review: bool = False):
        owned(jid); value=service.result(jid)
        if value is None: raise HTTPException(409,{"code":"result_not_ready","message":"result is not ready","retryable":True})
        if not fusion_review:
            value = {k:v for k,v in value.items() if k != 'fusion_review'}
        return {"schema_version":"studio-job-result-v1","job_id":jid,**value}
    return router
