from .atomic_file import write_atomic
from .project_resources import stream_memory
from .project_document import initial_project
from dataclasses import replace
import math
import hashlib, json, mimetypes, os, secrets, uuid, shutil, time
from datetime import datetime, timezone, timedelta
from pathlib import Path
from typing import Annotated, Literal

from fastapi import (
    APIRouter,
    Depends,
    FastAPI,
    File,
    Header,
    HTTPException,
    Request,
    Query,
    UploadFile,
)
from starlette.exceptions import HTTPException as StarletteHTTPException
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response, StreamingResponse
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field, ConfigDict

from .auth import Settings
from .db import Database
from .search_conditions import SearchConditions, initial_conditions, read_conditions, source_metadata
from .documents import DocumentService, build_router
from .job_routes import create_job_router
from .jobs import JobService
from .publish import MediaPublisher
from .publish_routes import build_publish_router
from .reading import SudachiReadingProposer, ReadingUnavailable, build_analysis_router
from .revisions import INITIAL_TTML, RevisionStore
from .studio.media import Asset, MediaError, MediaProbe, MediaService



def stamp():
    return datetime.now(timezone.utc).isoformat()

def create_app(
    data_dir: str | Path | None = None, settings: Settings | None = None,
    reading_proposer=None, publisher=None, separator_factory=None, runtime_settings=None, runtime_identity=None, runtime_manifest=None,
) -> FastAPI:
    cfg = settings or Settings.from_env()
    if cfg.mode != "local" and not cfg.trusted_gateway and not cfg.password:
        raise RuntimeError(
            "set STUDIO_PASSWORD, or enable STUDIO_TRUSTED_GATEWAY"
        )
    root = Path(
        data_dir or os.getenv("STUDIO_DATA_DIR", Path(__file__).parent / "data-projects-v6")
    )
    root = root.resolve()
    db = Database(root / "studio.sqlite3")
    from .storage_paths import validate_database_paths
    from .music_replacement import recover_music_replacements, replace_music
    recover_music_replacements(db, root)
    validate_database_paths(db)
    from .runtime_settings import RuntimeSettings, settings_router
    preferences = runtime_settings or RuntimeSettings(root / "settings.json")
    from .project_deletion import recover_deletions
    recover_deletions(db, root)
    uploads = root / 'uploads'
    shutil.rmtree(uploads, ignore_errors=True)
    uploads.mkdir(parents=True)
    with db.connect() as c:
        known = {r[0]: r[1] for r in c.execute('SELECT id, source_asset_id FROM projects')}
    for directory in (root / 'projects').glob('*'):
        if directory.name not in known:
            shutil.rmtree(directory)
        elif not known[directory.name]:
            for name in ('source', 'cache'):
                shutil.rmtree(directory / name, ignore_errors=True)
    from .studio.media_lifetime import MediaLifetime
    media_lifetime = MediaLifetime(root / 'projects')
    # Startup precedes all HTTP readers. Only disposable media derivatives are
    # reclaimed here; source files and registered vocal products are separate.
    for cache in (root / 'projects').glob('*/cache'):
        for path in cache.glob('*.wav'): path.unlink()
        for path in cache.glob('*.peaks-v1'):
            if path.is_dir(): shutil.rmtree(path)
    from .events import ProjectEventHub
    event_hub = ProjectEventHub()
    revisions = RevisionStore(db, root / "projects", event_hub=event_hub)
    from .vocals import VocalRunner
    from .vocal_routes import build_vocal_router, vocal_asset
    vocal_runner = VocalRunner(db, root / 'projects', separator_factory, media_lifetime=media_lifetime)
    configured_reading_proposer = reading_proposer or SudachiReadingProposer()
    if publisher is None:
        publisher = MediaPublisher()
    api = APIRouter(prefix="/api/v1")

    def fail(code, message, status=400, retryable=False, **extra):
        detail = {"code": code, "message": message, "retryable": retryable, **extra}
        raise HTTPException(status, detail)

    def auth(request: Request):
        token = request.cookies.get("studio_session")
        if cfg.mode == "local": return "local"
        if cfg.trusted_gateway:
            return "gateway"
        if not token:
            fail("unauthorized", "session required", 401)
        with db.connect() as c:
            row = c.execute(
                "SELECT 1 FROM sessions WHERE token_hash=? AND revoked=0 AND expires_at>?",
                (hashlib.sha256(token.encode()).hexdigest(), stamp()),
            ).fetchone()
        if not row:
            fail("unauthorized", "session expired", 401)
        return "local"

    def write(request: Request, subject=Depends(auth)):
        csrf = request.cookies.get("studio_csrf")
        if cfg.mode != "local" and not cfg.trusted_gateway and (
            not csrf or csrf != request.headers.get("x-csrf-token")
        ):
            fail("csrf_failed", "csrf token required", 403)
        return subject

    class Login(BaseModel):
        password: str | None = None

    class ProjectCreate(BaseModel):
        model_config = ConfigDict(extra='forbid')
        name: str = Field(min_length=1, max_length=200)
        upload_id: str | None = None
        source_filename: str | None = Field(default=None, max_length=1000)

    def asset_dto(row):
        metadata = json.loads(row[10] or "{}")
        return {
            "schema_version": "studio-asset-v1",
            "id": row[0],
            "filename": row[4] or "",
            "content_type": row[3],
            "size_bytes": row[2],
            "duration_ms": metadata.get("proxy_duration_ms"),
            "source_duration_ms": row[6],
            "status": "ready" if row[5] else "processing",
            "asset_hash": row[1],
            "source_start_ms": row[7] or 0,
            "proxy_offset_ms": metadata.get("proxy_offset_ms", 0),
        }

    @api.get("/session")
    def get_session(request: Request):
        try:
            subject = auth(request)
        except HTTPException:
            subject = None
        return {
            "schema_version": "studio-session-v1",
            "authenticated": subject is not None,
            "library_id": preferences.read()["library_id"],
            "mode": "local" if cfg.mode == "local" else "gateway" if cfg.trusted_gateway else "password",
            "user": {"id": "local", "name": "Local user"} if subject else None,
        }

    @api.post("/session")
    def login(body: Login, request: Request):
        if cfg.password and not secrets.compare_digest(
            body.password or "", cfg.password
        ):
            fail("invalid_credentials", "invalid password", 401)
        token, csrf = secrets.token_urlsafe(32), secrets.token_urlsafe(24)
        with db.transaction() as c:
            c.execute(
                "INSERT INTO sessions VALUES(?,?,0)",
                (
                    hashlib.sha256(token.encode()).hexdigest(),
                    (datetime.now(timezone.utc) + timedelta(hours=8)).isoformat(),
                ),
            )
        out = JSONResponse(
            {
                "schema_version": "studio-session-v1",
                "authenticated": True,
                "user": {"id": "local", "name": "Local user"},
            }
        )
        secure = request.url.scheme == "https"
        out.set_cookie(
            "studio_session",
            token,
            httponly=True,
            samesite="lax",
            secure=secure,
            max_age=28800,
        )
        out.set_cookie(
            "studio_csrf", csrf, samesite="lax", secure=secure, max_age=28800
        )
        return out

    @api.delete("/session")
    def logout(request: Request, _: object = Depends(write)):
        token = request.cookies.get("studio_session")
        if token:
            with db.transaction() as c:
                c.execute(
                    "UPDATE sessions SET revoked=1 WHERE token_hash=?",
                    (hashlib.sha256(token.encode()).hexdigest(),),
                )
        out = JSONResponse({"authenticated": False})
        out.delete_cookie("studio_session")
        out.delete_cookie("studio_csrf")
        return out

    @api.get("/runtime")
    def runtime(_=Depends(auth)):
        return runtime_identity or {"library_id": preferences.read()["library_id"]}

    @api.get("/capabilities")
    def capabilities():
        alignment_reason = alignment_unavailable()
        publish_available = publisher is not None and callable(getattr(publisher, "publish", None)) and shutil.which("ffprobe") is not None
        return {
            "schema_version": "studio-capabilities-v1",
            "items": [
                {"id": "assets", "enabled": True, "reason": None},
                {"id": "document.edit", "enabled": True, "reason": None},
                {"id": "job.run", "enabled": True, "reason": None},
                {"id": "job.alignment", "enabled": alignment_reason is None, "reason": alignment_reason["message"] if alignment_reason else None, "reason_code": alignment_reason["code"] if alignment_reason else None},
                {"id": "publish.stpp", "enabled": publish_available,
                 "reason": None if publish_available else "STPP publisher is not configured", "reason_code": None if publish_available else "publisher_missing"},
            ],
        }

    def staged_upload(token):
        if not isinstance(token, str) or len(token) != 32 or any(ch not in '0123456789abcdef' for ch in token):
            fail('upload_not_found', '上传已失效，请重新上传', 404)
        directory = uploads / token
        try: metadata = json.loads((directory / 'asset.json').read_text())
        except FileNotFoundError: fail('upload_not_found', '上传已失效，请重新上传', 404)
        return directory, metadata

    def adopt_upload(c, token, pid):
        directory, record = staged_upload(token)
        destination = root / 'projects' / pid
        destination.mkdir(parents=True, exist_ok=True)
        for name in ('source', 'cache'):
            if (directory / name).exists():
                (directory / name).rename(destination / name)
        c.execute('INSERT INTO assets VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', record)
        return c.execute('SELECT * FROM assets WHERE id=?', (token,)).fetchone()

    @api.post('/uploads')
    async def upload(request: Request, file: Annotated[UploadFile, File()], _: object = Depends(write)):
        # Each token owns independent files; no content-addressed shared asset library.
        with db.transaction():
            for metadata in uploads.glob('*/asset.json'):
                if metadata.stat().st_mtime < time.time() - 3600:
                    shutil.rmtree(metadata.parent)
        token = uuid.uuid4().hex
        directory = uploads / token
        directory.mkdir()
        temporary = directory / 'upload'
        successful = False
        try:
            digest = hashlib.sha256()
            with temporary.open('wb') as out:
                while chunk := await file.read(1024 * 1024):
                    out.write(chunk)
                    digest.update(chunk)
            from .studio.media import content_hash, probe_media
            from .upload_audio import prepare_upload
            normalized, name, decoded_duration_ms = await run_in_threadpool(prepare_upload, temporary, file.filename or 'audio')
            destination = directory / 'source' / 'original'
            destination.parent.mkdir(parents=True, exist_ok=True)
            if normalized == temporary:
                os.replace(temporary, destination)
                file_hash = digest.hexdigest()
            else:
                os.replace(normalized, destination)
                file_hash = await run_in_threadpool(content_hash, destination)
            probe = await run_in_threadpool(probe_media, destination)
            proxy_duration_ms = decoded_duration_ms if decoded_duration_ms is not None else probe.duration_ms
            size = destination.stat().st_size
            mime_type = mimetypes.guess_type(name)[0] or probe.mime_type
            if proxy_duration_ms is None:
                asset = Asset(token, file_hash, destination, name, size, replace(probe, mime_type=mime_type))
                proxy_duration_ms = (await run_in_threadpool(MediaService(directory).playback_proxy, asset)).duration_ms
            if await request.is_disconnected(): fail('upload_cancelled', '上传已取消', 409)
            record = [token, file_hash, size, mime_type, name, 1,
                      probe.duration_ms, probe.start_ms, probe.sample_rate, probe.channels,
                      json.dumps({'codec': probe.codec, 'container': probe.container,
                                  'proxy_offset_ms': 0, 'proxy_duration_ms': proxy_duration_ms, 'upload_name': file.filename}), stamp()]
            (directory / 'asset.json').write_text(json.dumps(record))
            successful = True
            return asset_dto(record)
        except MediaError as exc: fail('media_invalid', str(exc), 415)
        finally:
            temporary.unlink(missing_ok=True)
            await file.close()
            if not successful: shutil.rmtree(directory, ignore_errors=True)

    @api.delete('/uploads/{token}')
    def cancel_upload(token: str, _: object = Depends(write)):
        with db.transaction():
            directory, _ = staged_upload(token)
            shutil.rmtree(directory)
        return {'cancelled': token}

    class MusicUpload(BaseModel):
        model_config = ConfigDict(extra='forbid')
        upload_id: str = Field(pattern=r'^[a-f0-9]{32}$')
        revision: str = Field(min_length=1, max_length=200)
        expected_asset_id: str | None
        operation_id: str = Field(min_length=1, max_length=200)

    @api.post('/projects/{pid}/music')
    def attach_music(pid: str, body: MusicUpload, subject: str = Depends(write)):
        result = replace_music(db, root, pid, body.upload_id, body.revision,
            body.expected_asset_id, body.operation_id, subject, staged_upload, asset_dto)
        media_lifetime.invalidate(pid)
        event_hub.publish(pid, "revision_changed", revision=result["revision"], source_asset_id=result["asset"]["id"])
        return result

    @api.post('/projects/{pid}/music-cleanup')
    def cleanup_music(pid: str, _: object = Depends(write)):
        project(pid)
        from .music_replacement import _recover
        journal = root / '.replacing' / pid
        try:
            if journal.exists(): _recover(db, root, journal)
        except OSError: fail('music_cleanup_pending', '旧音频文件尚未释放，请停止播放／下载后重试', 409)
        return {'cleanup_pending': False}

    class VocalOffsetRequest(BaseModel):
        asset_id: str
        upload_id: str = Field(pattern=r'^[a-f0-9]{32}$')

    @api.post('/projects/{pid}/vocal-offset')
    def vocal_offset(pid: str, body: VocalOffsetRequest, _: object = Depends(write)):
        if project(pid)[2] != body.asset_id: fail('source_changed', '源音频已改变', 409)
        directory, _ = staged_upload(body.upload_id)
        from .vocal_offset import decode_reference, estimate_offset
        reference = decode_reference(asset_path_for_project(pid))
        uploaded = decode_reference(directory / 'source' / 'original')
        offset = estimate_offset(reference, uploaded)
        if offset is None:
            with db.connect() as c:
                rows = c.execute('SELECT metadata_json FROM vocal_results WHERE project_id=? AND source_asset_id=? ORDER BY rowid DESC', (pid, body.asset_id)).fetchall()
            for row in rows:
                metadata = json.loads(row[0])
                if metadata.get('source_kind') != 'upload' and vocal_runner.audio_available(pid, metadata):
                    offset = estimate_offset(decode_reference(vocal_runner.audio_path(pid, metadata)), uploaded)
                    break
        if project(pid)[2] != body.asset_id: fail('source_changed', '源音频已改变', 409)
        return {'offset_ms': offset}

    @api.post("/projects")
    def create_project(
        body: ProjectCreate,
        subject: str = Depends(write),
        idem: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
    ):
        name = body.name.strip()
        if not name:
            fail("invalid_name", "name cannot be blank", 422)
        digest = hashlib.sha256(
            json.dumps(
                [subject, "project.create", body.model_dump()],
                sort_keys=True,
                separators=(",", ":"),
            ).encode()
        ).hexdigest()
        key = idem or uuid.uuid4().hex
        pid = None
        try:
            with db.transaction() as c:
                old = c.execute(
                    "SELECT response,request_hash FROM idempotency WHERE key=?", (key,)
                ).fetchone()
                if old:
                    if old[1] != digest:
                        fail(
                            "idempotency_mismatch", "key was used for another request", 409
                        )
                    return json.loads(old[0])
                pid, t = uuid.uuid4().hex, stamp()
                rev = uuid.uuid4().hex
                asset = adopt_upload(c, body.upload_id, pid) if body.upload_id else None
                asset_id = asset[0] if asset else None
                path = root / 'projects' / pid / 'revisions' / f'{rev}.json'
                write_atomic(path, json.dumps(initial_project(INITIAL_TTML), ensure_ascii=False).encode())
                c.execute('INSERT INTO projects VALUES(?,?,?,?,?,?)', (pid, name, asset_id, rev, t, t))
                conditions = initial_conditions(root / 'projects' / pid / 'source' / 'original', body.source_filename or asset[4]) if asset else {'title':'','artist':'','album':''}
                c.execute('INSERT INTO search_conditions VALUES(?,?,?,?)', (pid, conditions['title'], conditions['artist'], conditions['album']))
                c.execute(
                    "INSERT INTO revisions VALUES(?,?,?,?,?)",
                    (rev, pid, None, db.paths.store(path), t),
                )
                result = {
                    "schema_version": "studio-project-v1",
                    "id": pid,
                    "name": name,
                    "updated_at": t,
                    "asset": asset_dto(asset) if asset else None,
                }
                c.execute(
                    "INSERT INTO idempotency VALUES(?,?,?,?,?)",
                    (key, subject, digest, json.dumps(result), t),
                )
        except Exception:
            if pid:
                # Move staged source back so an idempotent create can retry after a file/DB failure.
                if body.upload_id:
                    temporary = uploads / body.upload_id
                    for name in ('source','cache'):
                        source = root / 'projects' / pid / name
                        if source.exists(): source.rename(temporary / name)
                shutil.rmtree(root / 'projects' / pid, ignore_errors=True)
            raise
        if body.upload_id: shutil.rmtree(uploads / body.upload_id, ignore_errors=True)
        return result

    def project(pid):
        with db.connect() as c:
            row = c.execute("SELECT * FROM projects WHERE id=?", (pid,)).fetchone()
        if not row:
            fail("project_not_found", "project not found", 404)
        return row

    from .project_storage import build_storage_router
    api.include_router(build_storage_router(db, root, auth=auth, project_exists=project))
    from .project_archive import build_archive_router
    api.include_router(build_archive_router(db, root, auth=auth, write=write, project_exists=project))

    @api.get("/projects")
    def projects(_: object = Depends(auth), limit: int = 50, cursor: str | None = None):
        limit = max(1, min(limit, 100))
        with db.connect() as c:
            if cursor:
                mark = c.execute(
                    "SELECT updated_at,id FROM projects WHERE id=?", (cursor,)
                ).fetchone()
                rows = (
                    c.execute(
                        "SELECT * FROM projects WHERE (updated_at,id)<(?,?) ORDER BY updated_at DESC,id DESC LIMIT ?",
                        (mark[0], mark[1], limit + 1),
                    ).fetchall()
                    if mark
                    else []
                )
            else:
                rows = c.execute(
                    "SELECT * FROM projects ORDER BY updated_at DESC,id DESC LIMIT ?",
                    (limit + 1,),
                ).fetchall()
        items = [
            {
                "schema_version": "studio-project-v1",
                "id": r[0],
                "name": r[1],
                "updated_at": r[5],
            }
            for r in rows[:limit]
        ]
        return {
            "schema_version": "studio-project-list-v1",
            "items": items,
            "next_cursor": rows[limit - 1][0] if len(rows) > limit else None,
        }

    @api.get("/projects/{pid}")
    def get_project(pid: str, _: object = Depends(auth)):
        r, a = asset_for(pid)
        return {
            "schema_version": "studio-project-v1",
            "id": r[0],
            "name": r[1],
            "updated_at": r[5],
            "asset": asset_dto(a) if a else None,
            "music_cleanup_pending": (root / ".replacing" / pid).exists(),
        }

    @api.get("/projects/{pid}/search-conditions")
    def get_search_conditions(pid: str, _: object = Depends(auth)):
        project(pid)
        with db.connect() as c:
            return read_conditions(c, pid)

    @api.get("/projects/{pid}/source-metadata")
    def get_source_metadata(pid: str, tags_only: bool = False, _: object = Depends(auth)):
        _, asset = asset_for(pid)
        if not asset:
            fail("source_audio_missing", "请先上传源音频", 422)
        try:
            parsed = source_metadata(root / 'projects' / pid / 'source' / 'original', None if tags_only else asset[4] or '')
            values = SearchConditions(**parsed['conditions']).model_dump()
            metadata = parsed['metadata']
        except Exception:
            fail("source_metadata_failed", "源音频标签读取失败，请重试", 422)
        return {"asset_id": asset[0], "conditions": values, "metadata": metadata}

    @api.put("/projects/{pid}/search-conditions")
    def put_search_conditions(pid: str, body: SearchConditions, _: object = Depends(write)):
        with db.transaction() as c:
            if not c.execute("SELECT 1 FROM projects WHERE id=?", (pid,)).fetchone():
                fail("project_not_found", "项目不存在", 404)
            c.execute("INSERT INTO search_conditions VALUES(?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET title=excluded.title,artist=excluded.artist,album=excluded.album", (pid, body.title, body.artist, body.album))
        return body.model_dump()

    @api.delete("/projects/{pid}")
    def remove_project(pid: str, _: object = Depends(write)):
        from .project_deletion import delete_project
        result = delete_project(db, root, pid)
        preferences.delete_project(pid)
        return result

    def asset_for(pid, conn=None):
        if conn is None:
            with db.connect() as c:
                return asset_for(pid, c)
        r = conn.execute("SELECT * FROM projects WHERE id=?", (pid,)).fetchone()
        if not r:
            fail("project_not_found", "project not found", 404)
        return r, conn.execute("SELECT * FROM assets WHERE id=?", (r[2],)).fetchone() if r[2] else None

    def asset_model(row, pid):
        return Asset(
            row[0],
            row[1],
            root / 'projects' / pid / 'source' / 'original',
            row[4],
            row[2],
            MediaProbe(row[6], row[7] or 0, row[8], row[9], None, None, row[3]),
        )

    from .beat_grid import beat_grid_router
    api.include_router(beat_grid_router(db, revisions, auth=auth, fail=fail, asset_for=asset_for,
                                        asset_model=asset_model, media_lifetime=media_lifetime))

    @api.put('/projects/{pid}/media-users/{page_id}')
    def media_heartbeat(pid: str, page_id: uuid.UUID, _=Depends(write)):
        project(pid)
        media_lifetime.heartbeat(pid, str(page_id))
        return Response(status_code=204)

    @api.delete('/projects/{pid}/media-users/{page_id}')
    def media_leave(pid: str, page_id: uuid.UUID, _=Depends(write)):
        media_lifetime.leave(pid, str(page_id))
        return Response(status_code=204)

    @api.get('/projects/{pid}/audio/file')
    def audio_file(pid: str, request: Request, _: object = Depends(auth)):
        from urllib.parse import quote
        from .project_resources import stream_file
        with db.project_read(pid):
            _, source = asset_for(pid)
            if not source: fail('audio_not_found', 'audio not found', 404)
            asset = asset_model(source, pid)
            response = stream_file(asset.path, source[3], request.headers.get('range'), request.headers.get('if-range'))
            response.headers['Content-Disposition'] = "attachment; filename*=UTF-8''" + quote(source[4], safe='')
            return response

    @api.get("/projects/{pid}/audio")
    def audio(pid: str, request: Request, vocal: str | None = None, source: str | None = None, _: object = Depends(auth)):
        with db.project_read(pid):
            _, a = asset_for(pid)
            if not a:
                fail("audio_not_found", "audio not found", 404)
            if source and source != a[0]: fail('source_conflict', '源音频已改变，请重新加载播放', 409)
            asset = vocal_asset(vocal_runner, pid, vocal) if vocal else asset_model(a, pid)
            media, release = media_lifetime.retain(pid)
            try:
                proxy = media.playback_proxy(asset)
                return stream_memory(proxy, f'"{asset.content_hash}-pcm-v1"', request.headers.get('range'), request.headers.get('if-range'), release)
            except BaseException:
                release()
                raise

    @api.get("/projects/{pid}/waveform")
    def waveform(
        pid: str,
        vocal: str | None = None,
        level: int = 0,
        start_ms: int = 0,
        end_ms: int = 1_000,
        _: object = Depends(auth),
    ):
        with db.project_read(pid):
            _, a = asset_for(pid)
            if not a: fail('audio_not_found', '上传音乐后可用', 404)
            try:
                asset = vocal_asset(vocal_runner, pid, vocal) if vocal else asset_model(a, pid)
                with media_lifetime.use(pid) as media:
                    peaks = media.peaks(asset, level=level, start_ms=start_ms, end_ms=end_ms)
            except MediaError as exc:
                fail("waveform_invalid", str(exc), 422)
            return {
                "schema_version": "studio-waveform-v1",
                "asset_id": a[0],
                "asset_hash": peaks.asset_hash,
                "version": peaks.version,
                "level": level,
                "start_ms": peaks.start_ms,
                "end_ms": peaks.end_ms,
                "bucket_ms": peaks.bucket_ms,
                "minimum": peaks.minimum,
                "maximum": peaks.maximum,
            }

    @api.get("/projects/{pid}/pcm")
    def pcm_window(pid: str, start_ms: int, end_ms: int, vocal: str | None = None, _: object = Depends(auth)):
        """Read a PCM proxy window of at most 4,060 milliseconds (FFT context included)."""
        with db.project_read(pid):
            _, row = asset_for(pid)
            if not row:
                fail("audio_not_found", "audio not found", 404)
            try:
                with media_lifetime.use(pid) as media:
                    data, rate, channels = media.pcm_window(vocal_asset(vocal_runner, pid, vocal) if vocal else asset_model(row, pid), start_ms=start_ms, end_ms=end_ms)
            except MediaError as exc:
                fail("pcm_invalid", str(exc), 422)
            return Response(data, media_type="application/octet-stream", headers={"X-Sample-Rate": str(rate), "X-Channels": str(channels), "Cache-Control": "private, max-age=60"})

    def excerpt_asset(pid, vocal, source_asset_id):
        _, row = asset_for(pid)
        if not row:
            fail('audio_not_found', '上传音乐后可用', 404)
        if source_asset_id and source_asset_id != row[0]:
            fail('source_conflict', '源音频已改变，请重新读取项目', 409)
        if not vocal:
            return asset_model(row, pid), row[0]
        try: _, metadata = vocal_runner.get(pid, vocal)
        except KeyError: fail('vocal_not_found', '人声结果不存在', 404)
        if metadata['source_asset_id'] != row[0]:
            fail('source_conflict', '人声与当前源音频不匹配', 409)
        return vocal_asset(vocal_runner, pid, vocal), row[0]

    @api.get('/projects/{pid}/audio-excerpt')
    def audio_excerpt(pid: str, start_ms: int, end_ms: int, vocal: str | None = None, source_asset_id: str | None = None,
                      channel_view: Literal['mix', 'mid', 'side', 'left', 'right'] = 'mix', _: object = Depends(auth)):
        with db.project_read(pid):
            asset, _ = excerpt_asset(pid, vocal, source_asset_id)
            try:
                with media_lifetime.use(pid) as media:
                    data, actual_start, actual_end = media.audio_excerpt(asset, start_ms=start_ms, end_ms=end_ms, channel_view=channel_view)
            except MediaError as exc:
                fail('audio_excerpt_invalid', str(exc), 422)
            return Response(data, media_type='audio/wav', headers={
                'X-Actual-Start-Ms': str(actual_start), 'X-Actual-End-Ms': str(actual_end),
                'X-Sample-Rate': '16000', 'X-Source-Kind': 'vocal' if vocal else 'original',
                'X-Channel-View': channel_view,
                'Cache-Control': 'no-store'})

    @api.get('/projects/{pid}/spatial-acoustics')
    def spatial_acoustics(pid: str, start_ms: int, end_ms: int, vocal: str | None = None,
                          source_asset_id: str | None = None, _: object = Depends(auth)):
        with db.project_read(pid):
            asset, asset_id = excerpt_asset(pid, vocal, source_asset_id)
            try:
                with media_lifetime.use(pid) as media:
                    measurements = media.spatial_acoustics(asset, start_ms=start_ms, end_ms=end_ms)
            except MediaError as exc:
                fail('spatial_window_invalid', str(exc), 422)
        return {'schema_version': 'studio-spatial-acoustics-v1', 'asset_id': asset_id,
                'source': 'vocal' if vocal else 'original', 'vocal_result_id': vocal,
                'stft_mid_bypassed': asset.mid_weight is not None, **measurements}

    def job_project_exists(pid):
        try:
            project(pid)
            return True
        except HTTPException:
            return False

    def asset_path_for_project(pid):
        _, row = asset_for(pid)
        if not row:
            raise ValueError("project source asset not found")
        return root / 'projects' / pid / 'source' / 'original'

    from .alignment import AlignmentRunner, AlignmentRevisionMismatchError, alignment_unavailable
    from .alignment_projection import project_alignment, alignment_envelope
    from .alignment_models import AlignmentModels, reading_options, resolve_smart_extend
    model_catalog = AlignmentModels(preferences, Path(runtime_identity['data_dir']).parent if runtime_identity is not None else None)
    from .vocal_models import VocalModels
    vocal_models = VocalModels(preferences, model_catalog.package_root)
    alignment_runner = AlignmentRunner(db, root / 'projects', model_catalog, configured_reading_proposer)

    from .runtime_devices import RuntimeDevices
    devices = RuntimeDevices(preferences if cfg.mode == "local" else None,
                             (runtime_manifest or {'target':'windows-x64-cpu'}) if cfg.mode == 'local' else None)
    from .pitch import PitchRunner, pitch_router
    from .pitch_models import PitchModels
    pitch_models = PitchModels(preferences, model_catalog.package_root)
    from .model_downloads import ModelDownloads
    model_downloads = ModelDownloads({'alignment':model_catalog,'vocal':vocal_models,'pitch':pitch_models},
                                     model_catalog.package_root,can_install=cfg.mode == 'local',
                                     refresh=devices.refresh,device=lambda:devices.snapshot('pitch')['pitch']['actual'])
    pitch_runner = PitchRunner(db, vocal_runner, pitch_models, devices)
    api.include_router(pitch_router(db, pitch_models, devices, auth=auth, project_exists=project))

    @api.get('/vocal-models')
    def vocal_catalog(refresh: bool = False, _=Depends(auth)):
        if refresh:
            devices.refresh()
        return {**vocal_models.scan(refresh), 'devices': devices.snapshot('vocal'),
                'selected_model_id': preferences.read()['values'].get('studio:vocal-model', 'demucs')}

    @api.post('/vocal-models/directory')
    def vocal_directory(body: dict, _=Depends(write)):
        try:
            if set(body) != {'path'}: raise ValueError('需要模型目录或默认目录')
            with model_downloads.directory_change('vocal'):
                result = vocal_models.apply(body['path'])
            devices.refresh()
            return result
        except (ValueError, OSError) as exc: fail('vocal_directory_invalid', str(exc), 422)

    @api.post('/pitch-models/directory')
    def pitch_directory(body: dict, _=Depends(write)):
        try:
            if set(body) != {'path'}: raise ValueError('需要模型目录或默认目录')
            with model_downloads.directory_change('pitch'):
                pitch_models.apply(body['path'])
            devices.refresh()
            device = devices.snapshot('pitch')['pitch']
            return {**pitch_models.scan(device['actual'], True), 'device': device}
        except (ValueError, OSError) as exc: fail('pitch_directory_invalid', str(exc), 422)

    def capture_vocal(pid, params):
        if params.get('upload_id') or params.get('retry_analysis_id'): return
        model_id = params.get('model_id')
        if model_id is not None:
            try: params['_vocal_model'] = vocal_models.capture(model_id)
            except (ValueError, OSError) as exc: fail('vocal_model_unavailable', str(exc), 422)
            params['model_name'] = params['_vocal_model']['name']
        if not params.get('force_separation'):
            reusable = vocal_runner.reusable(pid, params['asset_id'], model_id)
            if reusable:
                params['_reuse_vocal_id'] = reusable
                return
        if vocal_runner.separator_factory or model_id is not None: return
        try:
            params['_vocal_model'] = vocal_models.capture()
            params['model_name'] = params['_vocal_model']['name']
        except (ValueError, OSError) as exc: fail('vocal_model_unavailable', str(exc), 422)

    @api.get('/alignment-models')
    def alignment_models(refresh: bool = False, _=Depends(auth)):
        if refresh:
            devices.refresh()
        return model_catalog.scan(refresh)

    @api.post('/alignment-models/directory')
    def alignment_models_directory(body: dict, _=Depends(write)):
        try:
            if set(body) != {'path'}: raise ValueError('需要模型目录或默认目录')
            with model_downloads.directory_change('alignment'):
                result = model_catalog.apply(body['path'])
            devices.refresh()
            return result
        except (ValueError, OSError) as exc: fail('alignment_directory_invalid', str(exc), 422)

    def alignment_revision_mismatch(exc):
        fail('alignment_revision_mismatch', str(exc), 409, retryable=False,
             reason='revision_mismatch', current_revision=exc.current_revision,
             params={'expected_revision': exc.expected_revision, 'current_revision': exc.current_revision,
                     'next_action': 'reload_project_and_preview_alignment'})

    class DownloadRequest(BaseModel):
        model_config = ConfigDict(extra='forbid')
        package_ids: list[str] = Field(min_length=1, max_length=20)

    @api.get('/model-downloads')
    def downloads_catalog(refresh: bool = False, _=Depends(auth)):
        if refresh:
            devices.refresh()
        return model_downloads.snapshot(refresh)

    @api.post('/model-downloads')
    def downloads_start(body: DownloadRequest, _=Depends(write)):
        try: return model_downloads.enqueue(body.package_ids)
        except PermissionError as exc: fail('model_installation_unavailable',str(exc),403)
        except ValueError as exc: fail('model_download_invalid',str(exc),422)

    @api.get('/model-downloads/{task_id}')
    def downloads_task(task_id: str, _=Depends(auth)):
        try: return model_downloads.get(task_id)
        except KeyError: fail('model_download_not_found','下载任务不存在',404)

    @api.post('/model-downloads/{task_id}/cancel')
    def downloads_cancel(task_id: str, _=Depends(write)):
        try: return model_downloads.cancel(task_id)
        except KeyError: fail('model_download_not_found','下载任务不存在',404)

    @api.get('/projects/{pid}/alignment-preview')
    def alignment_preview(pid: str, revision: str, model: str, fusion_model_ids: list[str] | None = Query(default=None), vocal_result_id: str | None = None,
                          normalize_input: bool = True, strip_tone_digits: bool = False, convert_particles: bool = True,
                          line_role: Literal['all', 'main', 'background'] = 'all',
                          smart_extend: Literal['auto', 'on', 'off'] = 'auto', scope_ids: list[str] | None = Query(default=None),
                          audio_source: Literal['vocals','original'] = 'vocals', crop_vocals: bool = True,
                          use_hints: bool = False, line_blank: bool = False, rest_blank: bool = False, rest_token: bool = False,
                          scope_envelope_ids: list[str] | None = Query(default=None), _=Depends(auth)):
        project(pid)
        try:
            snapshot, asset = alignment_runner.snapshot(pid, revision)
            if vocal_result_id is not None: alignment_runner.validate_vocal(pid, vocal_result_id, asset)
            options = {'normalize_input':normalize_input, 'strip_tone_digits':strip_tone_digits, 'convert_particles':convert_particles}
            if scope_envelope_ids is not None or scope_ids is not None: alignment_envelope(snapshot, scope_ids or [], scope_envelope_ids)
            if (model == 'fusion') != (fusion_model_ids is not None):
                raise ValueError('融合模式需要指定参与模型')
            options.update(vocal_result_id=vocal_result_id, scope_envelope_ids=scope_envelope_ids,
                           audio_source=audio_source, crop_vocals=crop_vocals, use_hints=use_hints,
                           line_blank=line_blank, rest_blank=rest_blank, rest_token=rest_token)
            if model == 'fusion' and audio_source != 'vocals': raise ValueError('多模型融合需要使用分离人声')
            key, selected = model_catalog.preview(fusion_model_ids if model == 'fusion' else model, {**options, 'smart_extend':smart_extend, 'revision':revision, 'scope_ids':scope_ids, 'line_role':line_role})
            summary = project_alignment(snapshot, use_hints, model=selected, particle_analyzer=configured_reading_proposer,
                                        scope_ids=scope_ids, line_role=line_role, **reading_options(options, selected))['summary']
            return {**summary, **({'fusion_models':[m['id'] for m in selected['members']],
                                  'fusion_members':[{'id':m['id'],'name':m['name'],'type':m['type'],'label':m.get('label',m['name'])} for m in selected['members']],
                                  'phonetics_model': selected['name']} if 'members' in selected else {}), 'model_preview':key, 'input_unit': selected['input_unit'],
                    'smart_extend_applied': resolve_smart_extend(smart_extend, selected)}
        except AlignmentRevisionMismatchError as exc: alignment_revision_mismatch(exc)
        except (ValueError, ReadingUnavailable) as exc: fail('alignment_input_invalid', str(exc), 409)

    def validate_job_request(pid, kind, params):
        if kind == 'pitch':
            pitch_runner.validate(pid, params)
            return
        if kind == 'alignment':
            try: snapshot = alignment_runner.validate(pid, params)
            except AlignmentRevisionMismatchError as exc: alignment_revision_mismatch(exc)
            except (ValueError, ReadingUnavailable) as exc: fail('alignment_input_invalid', str(exc), 422)
            if params['audio_source'] == 'original' and not params['crop_vocals']:
                params['_skip_vocal'] = True
            elif params.get('vocal_result_id') or snapshot['acoustics']['analysisId']:
                params['_has_vocal'] = True
            else:
                capture_vocal(pid, params)
            return
        if kind == 'vocal':
            row = project(pid)
            if not row[2] or params.get('asset_id') != row[2]: fail('job_input_invalid', '人声任务需要当前项目源音频', 422)
            if set(params) - {'asset_id', 'retry_analysis_id', 'upload_id', 'offset_ms', 'force_separation', 'model_id', 'extract_backing', 'backing_lead_model', 'backing_vocal_model', 'backing_stft_mid', 'backing_mid_weight', 'track_role', 'auto_analyze_pitch'}: fail('job_input_invalid', '人声参数由服务配置', 422)
            if 'track_role' in params and (params['track_role'] not in ('vocal', 'backing') or not params.get('upload_id')):
                fail('job_input_invalid', '轨道角色仅用于上传人声或背景', 422)
            if params.get('track_role') == 'backing' and set(params) & {'extract_backing', 'retry_analysis_id', 'force_separation', 'model_id'}:
                fail('job_input_invalid', '上传背景不能与分离或重分析参数同时指定', 422)
            if 'force_separation' in params and (type(params['force_separation']) is not bool or params.get('retry_analysis_id') or params.get('upload_id')): fail('job_input_invalid', '重新分离参数无效', 422)
            if 'model_id' in params and (params['model_id'] not in ('demucs', 'bs-karaoke') or params.get('retry_analysis_id') or params.get('upload_id')): fail('job_input_invalid', '人声模型 ID 或请求组合无效', 422)
            if 'offset_ms' in params and 'upload_id' not in params: fail('job_input_invalid', '偏移仅用于上传人声', 422)
            if 'upload_id' in params:
                params.setdefault('track_role', 'vocal')
                if params.get('retry_analysis_id'): fail('job_input_invalid', '上传与重试不可同时指定', 422)
                offset = params.get('offset_ms')
                if isinstance(offset, bool) or not isinstance(offset, (int, float)) or not math.isfinite(offset): fail('job_input_invalid', '偏移必须为有效毫秒数', 422)
                directory, upload = staged_upload(params['upload_id'])
                params['_upload_path'] = str(directory / 'source' / 'original')
                params['upload_name'] = json.loads(upload[10]).get('upload_name', upload[4])
            if params.get('retry_analysis_id'):
                if not isinstance(params['retry_analysis_id'], str): fail('job_input_invalid', '分析结果标识无效', 422)
                try: result, _ = vocal_runner.get(pid, params['retry_analysis_id'])
                except KeyError: fail('job_input_invalid', '可重用人声不存在', 422)
                if result['source_asset_id'] != row[2] or result['status'] not in {'separated', 'ready'}: fail('job_input_invalid', '只可分析当前源音频的人声结果', 422)
            for key, default in (('auto_analyze_pitch', False), ('extract_backing', False), ('backing_stft_mid', True)):
                params.setdefault(key, default)
                if type(params[key]) is not bool: fail('job_input_invalid', '背景开关必须为布尔值', 422)
            params.setdefault('backing_lead_model', 'bs-karaoke')
            params.setdefault('backing_vocal_model', 'demucs')
            if any(params[key] not in ('bs-karaoke', 'demucs') for key in ('backing_lead_model', 'backing_vocal_model')):
                fail('job_input_invalid', '背景模型 ID 无效', 422)
            params.setdefault('backing_mid_weight', 1.)
            weight = params['backing_mid_weight']
            if isinstance(weight, bool) or not isinstance(weight, (int, float)) or not math.isfinite(weight) or not 0 <= weight <= 3:
                fail('job_input_invalid', '中置强度必须为 0–3 的有限数值', 422)
            if params['extract_backing']:
                if params.get('upload_id') or params.get('retry_analysis_id'): fail('job_input_invalid', '背景分离不能与上传或单轨重分析同时指定', 422)
                try:
                    params['_backing_models'] = {kind: vocal_models.capture(kind) for kind in {params['backing_lead_model'], params['backing_vocal_model']}}
                except (ValueError, OSError) as exc: fail('vocal_model_unavailable', str(exc), 422)
            params['bound_revision'] = row[3]
            params['model_name'] = os.getenv('STUDIO_VOCAL_MODEL', 'htdemucs')
            params['device'] = os.getenv('STUDIO_COMPUTE_DEVICE', 'cpu')
            capture_vocal(pid, params)
            if params['extract_backing'] and not params.get('force_separation'):
                backing = vocal_runner.find_backing(pid, params['asset_id'], {'lead_model':params['backing_lead_model'], 'vocal_model':params['backing_vocal_model']})
                if backing: params['_reuse_backing_id'] = backing['id']
            return
        fail('job_kind_removed', '不支持此任务类别', 422)

    job_service = JobService(db, devices=devices, asset_path=asset_path_for_project, vocal_runner=vocal_runner,
                             alignment_runner=alignment_runner, pitch_runner=pitch_runner, event_hub=event_hub)
    api.include_router(create_job_router(job_service, job_project_exists, auth_dependency=auth, write_dependency=write, validate_request=validate_job_request))
    api.include_router(build_vocal_router(vocal_runner, auth=auth, project_exists=project))
    api.include_router(build_analysis_router(configured_reading_proposer, write=write))
    from .shape_routes import shape_router
    api.include_router(shape_router(write=write))
    from .dictionaries import Dictionaries
    from .dictionary_routes import dictionary_router
    dictionaries = Dictionaries(root / "dictionaries", os.getenv("STUDIO_DICTIONARIES_DIR"))
    api.include_router(dictionary_router(dictionaries, auth=auth, write=write))
    api.include_router(build_router(DocumentService(revisions), auth=auth, write=write, project_exists=project))
    from .lyric_sources import build_sources_router
    api.include_router(build_sources_router(write=write))
    api.include_router(build_publish_router(db, revisions, publisher=publisher, auth=auth, write=write, project_row=project, asset_path=asset_path_for_project))

    @api.get("/projects/{pid}/events")
    async def project_events(pid: str, request: Request, _: object = Depends(auth)):
        project(pid)

        async def stream():
            import asyncio
            yield ": connected\n\n"
            iterator = event_hub.subscribe(pid)
            pending = asyncio.create_task(anext(iterator, None))
            try:
                while True:
                    if await request.is_disconnected():
                        break
                    done, _ = await asyncio.wait({pending}, timeout=25.0)
                    if not done:
                        yield ": ping\n\n"
                        continue
                    event = pending.result()
                    if event is None:
                        break
                    yield f"event: {event['type']}\ndata: {json.dumps(event, ensure_ascii=False)}\n\n"
                    pending = asyncio.create_task(anext(iterator, None))
            finally:
                pending.cancel()
                try:
                    await pending
                except asyncio.CancelledError:
                    pass
                await iterator.aclose()

        return StreamingResponse(
            stream(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    app = FastAPI(title="Lazulite Studio API", version="0.3.0")
    api.include_router(settings_router(preferences, auth=auth, write=write, on_change=devices.refresh, patch_guard=model_downloads.settings_change))
    app.state.jobs = job_service
    app.state.event_hub = event_hub
    app.state.media_lifetime = media_lifetime
    app.state.model_downloads = model_downloads
    @app.on_event("startup")
    async def start_media():
        media_lifetime.start()
    app.include_router(api)
    @app.on_event("shutdown")
    async def shutdown_jobs():
        model_downloads.close()
        event_hub.close()
        media_lifetime.close()
        job_service.close()
        dictionaries.close()

    @app.exception_handler(HTTPException)
    async def http_error(request: Request, exc: HTTPException):
        d = (
            exc.detail
            if isinstance(exc.detail, dict)
            else {"code": "http_error", "message": str(exc.detail), "retryable": False}
        )
        return JSONResponse(
            {**d, "request_id": request.headers.get("x-request-id", uuid.uuid4().hex)},
            status_code=exc.status_code,
        )

    @app.exception_handler(StarletteHTTPException)
    async def starlette_error(request: Request, exc: StarletteHTTPException):
        if isinstance(exc.detail, dict):
            detail = exc.detail
        elif exc.status_code == 404:
            detail = {
                "code": "not_found",
                "message": "resource not found",
                "retryable": False,
            }
        elif exc.status_code == 405:
            detail = {
                "code": "method_not_allowed",
                "message": "method not allowed",
                "retryable": False,
            }
        else:
            detail = {
                "code": "http_error",
                "message": str(exc.detail),
                "retryable": False,
            }
        return JSONResponse(
            {
                **detail,
                "request_id": request.headers.get("x-request-id", uuid.uuid4().hex),
            },
            status_code=exc.status_code,
        )

    @app.exception_handler(RequestValidationError)
    async def validation(request: Request, exc: RequestValidationError):
        return JSONResponse(
            {
                "code": "validation_error",
                "message": "请求字段不合法：" + "；".join(".".join(map(str, item["loc"])) + "（" + item["type"] + "）" for item in exc.errors()),
                "reason": "invalid_fields",
                "params": {"fields": [{"path": list(item["loc"]), "reason": item["type"]} for item in exc.errors()]},
                "retryable": False,
                "request_id": request.headers.get("x-request-id", uuid.uuid4().hex),
            },
            status_code=422,
        )

    return app
