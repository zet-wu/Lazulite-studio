"""Single-process portable launcher. Run with the distribution's own Python."""
import argparse
import json
import logging
from logging.handlers import RotatingFileHandler
import os
from pathlib import Path
import socket
import sys
import threading
import time
import urllib.request
import uuid
import webbrowser
from .atomic_file import write_atomic
from .instance_lock import InstanceLock, AlreadyRunning
from .runtime_settings import RuntimeSettings


def handshake(origin, expected):
    try:
        # Ignore host proxy environment, including corporate localhost proxies.
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(origin + '/api/v1/runtime', timeout=1) as response:
            value = json.load(response)
        return all(value.get(key) == expected[key] for key in ('nonce', 'library_id', 'data_dir', 'port', 'version'))
    except (OSError, ValueError, KeyError):
        return False


def configure_environment(root, manifest):
    binaries = root / 'runtime' / 'ffmpeg'
    python = root / 'runtime' / 'python'
    suffix = '.exe' if os.name == 'nt' else ''
    for name in ('ffmpeg', 'ffprobe'):
        if not (binaries / (name + suffix)).is_file(): raise RuntimeError(f'缺少包内 {name}，请恢复完整运行时组件')
    os.environ['PATH'] = os.pathsep.join([str(binaries), str(python), os.environ.get('PATH', '')])
    os.environ['PYTHONNOUSERSITE'] = '1'
    os.environ['PYTHONUTF8'] = '1'  # Inherited by model/device child interpreters.
    os.environ.pop('PYTHONPATH', None)
    for key in ('STUDIO_COMPUTE_DEVICE', 'PYTORCH_ENABLE_MPS_FALLBACK'):
        os.environ.pop(key, None)
    os.environ['STUDIO_VOCAL_MODEL'] = 'htdemucs'
    os.environ['STUDIO_ALIGNMENT_MODELS_DIR'] = str(root / 'models')
    os.environ['STUDIO_PITCH_MODELS_DIR'] = str(root / 'pitch-models')
    os.environ['STUDIO_VOCAL_MODELS_DIR'] = str(root / 'vocal-models')
    os.environ['STUDIO_DEMUCS_REPO'] = str(root / 'vocal-models' / 'demucs')
    os.environ['STUDIO_DICTIONARIES_DIR'] = str(root / 'resources' / 'dictionaries')
    os.environ['HF_HUB_OFFLINE'] = '1'
    os.environ['TRANSFORMERS_OFFLINE'] = '1'
    os.environ['HF_HOME'] = str(root / 'data/runtime/huggingface')
    os.environ['TORCH_HOME'] = str(root / 'data/runtime/torch')


def launch(root, *, no_browser=False):
    root = Path(root).resolve()
    manifest = json.loads((root / 'manifest.json').read_text(encoding='utf-8'))
    if manifest.get('target') not in {'windows-x64-cpu', 'windows-x64-cuda', 'macos-arm64'}:
        raise ValueError('程序包类型无效')
    data = root / 'data'
    try:
        lock = InstanceLock(data).__enter__()
    except AlreadyRunning:
        matched = False
        for _ in range(80):
            try:
                identity = json.loads((data / 'runtime/identity.json').read_text(encoding='utf-8'))
                origin = f'http://127.0.0.1:{identity["port"]}'
                if identity['data_dir'] == str(data) and handshake(origin, identity):
                    matched = True; break
            except (OSError, ValueError, KeyError): pass
            time.sleep(.25)
        if not matched:
            raise RuntimeError('数据目录已被占用，但运行身份未就绪或不匹配；请检查原终端')
        if not no_browser: webbrowser.open(origin + '/projects')
        print('已打开正在运行的 Studio：' + origin)
        return
    sock = None
    mcp_handle = None
    try:
        preferences = RuntimeSettings(data / 'settings.json')
        value = preferences.read()
        port = int(value['values'].get('port', '15173'))
        sock = socket.socket()
        if os.name == 'nt': sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        try: sock.bind(('127.0.0.1', port))
        except OSError as exc: raise RuntimeError(f'固定端口 {port} 已被占用；请关闭原程序或在 data/settings.json 中修改 port') from exc
        configure_environment(root, manifest)
        logs = root / 'logs'; logs.mkdir(exist_ok=True)
        handler = RotatingFileHandler(logs / 'studio.log', maxBytes=5*1024*1024, backupCount=3, encoding='utf-8')
        class SummaryOnly(logging.Filter):
            def filter(self, record):
                if record.exc_info:
                    record.msg = str(record.msg) + ' (' + record.exc_info[0].__name__ + ')'
                    record.exc_info = None; record.exc_text = None
                return True
        handler.addFilter(SummaryOnly())
        handler.setFormatter(logging.Formatter('%(asctime)s %(levelname)s %(name)s %(message)s'))
        logging.getLogger().addHandler(handler)
        logging.getLogger().setLevel(logging.INFO)
        origin = f'http://127.0.0.1:{port}'
        identity = {'nonce': uuid.uuid4().hex, 'library_id': value['library_id'], 'data_dir': str(data), 'port': port, 'pid': os.getpid(), 'started_at': time.time(), 'version': manifest['version'], 'target':manifest['target']}
        from .app import create_app
        from .auth import Settings
        from .local_web import mount_frontend
        from .mcp_host import find_mcp_runtime, mount_mcp_proxy, start_mcp_process
        app = create_app(data / 'projects', Settings(mode='local'), runtime_settings=preferences,
                         runtime_identity=identity, runtime_manifest=manifest)
        identity_path = data / 'runtime/identity.json'
        write_atomic(identity_path, json.dumps(identity).encode())
        mcp_runtime = find_mcp_runtime(root)
        if mcp_runtime:
            node_bin, mcp_script = mcp_runtime
            mcp_handle = start_mcp_process(node_bin, mcp_script, studio_origin=origin, identity_file=identity_path)
            mount_mcp_proxy(app, f'http://127.0.0.1:{mcp_handle.port}')
        mount_frontend(app, root / 'app/frontend/dist')
        import uvicorn
        from .local_server import LocalServer
        server = LocalServer(uvicorn.Config(app, host='127.0.0.1', port=port, workers=1, proxy_headers=False, access_log=False, log_config=None, timeout_graceful_shutdown=10), app.state.jobs)
        done = threading.Event()
        def ready():
            for _ in range(120):
                if done.wait(.25): return
                if server.started and handshake(origin, identity):
                    if not no_browser: webbrowser.open(origin + '/projects')
                    return
        watcher = threading.Thread(target=ready, daemon=True); watcher.start()
        mcp_line = f'\nMCP：{origin}/mcp' if mcp_handle else ''
        print(f'Studio {manifest["version"]}\n地址：{origin}{mcp_line}\n日志：{logs}\n保留此终端；Ctrl+C 停止服务。', flush=True)
        try: server.run(sockets=[sock])
        finally:
            done.set(); watcher.join(timeout=2)
            if mcp_handle: mcp_handle.stop()
            handler.close(); logging.getLogger().removeHandler(handler)
    finally:
        if mcp_handle: mcp_handle.stop()
        if sock: sock.close()
        lock.__exit__()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--root', type=Path, default=Path(__file__).resolve().parents[2])
    parser.add_argument('--no-browser', action='store_true')
    parser.add_argument('--new-library-id', action='store_true', help='仅用于复制后的独立资料库；停服后显式重置身份')
    args = parser.parse_args()
    try:
        if args.new_library_id:
            with InstanceLock(args.root / 'data'):
                settings = RuntimeSettings(args.root / 'data/settings.json')
                value = settings.read(); value['library_id'] = uuid.uuid4().hex
                settings._write(value)
            return
        launch(args.root, no_browser=args.no_browser)
    except KeyboardInterrupt:
        # Covers Ctrl+C during initial imports, before the server installs handlers.
        print('Studio 已停止。', flush=True)
    except (OSError, ValueError, RuntimeError) as exc:
        print(f'无法启动 Studio：{exc}', file=sys.stderr, flush=True)
        raise SystemExit(1)


if __name__ == '__main__': main()
