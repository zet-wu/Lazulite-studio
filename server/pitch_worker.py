"""GAME inference isolated in the supervised model worker."""
from dataclasses import asdict
import json
from pathlib import Path
import sys

from .runtime_devices import DeviceFailure, device_failure
from .worker_process import PREFIX, WorkerCancelled


def run(request, emit, cancelled):
    import torch
    from lazulite.events import Cancelled
    from lazulite.models.audio import AudioBuffer
    from lazulite.pitch.game.transcribe import load_model, transcribe

    from .db import Database
    from .studio.media_lifetime import MediaLifetime
    from .vocals import VocalRunner

    root = Path(request['root'])
    project_root = root / 'projects'
    vocal = VocalRunner(Database(root / 'studio.sqlite3'), project_root, cleanup=False,
                        media_lifetime=MediaLifetime(project_root))
    pid, rid = request['project_id'], request['vocal_result_id']
    device = request['device']
    try:
        if cancelled():
            raise WorkerCancelled()
        _, metadata = vocal.get(pid, rid)
        samples, rate = vocal.resolve_vocal_audio(pid, metadata)
        if device == 'cpu':
            torch.set_num_threads(min(8, torch.get_num_threads()))
        emit('stage', 'pitch_loading_model')
        model, languages = load_model(request['directory'], device)
        torch.manual_seed(0)
        emit('stage', 'pitch_transcribing')
        notes = transcribe(AudioBuffer(samples.T, rate), model, languages, language=request['language'], cancel=cancelled)
        return {'notes': [asdict(note) for note in notes]}
    except Cancelled as exc:
        raise WorkerCancelled() from exc
    except RuntimeError as exc:
        if device_failure(exc, device):
            raise DeviceFailure('pitch', device) from exc
        raise
    finally:
        vocal.close()


def main():
    def send(kind, **values):
        print(PREFIX + json.dumps({'kind': kind, **values}, allow_nan=False), flush=True)

    def cancelled():
        send('boundary')
        reply = sys.stdin.readline()
        return not reply or json.loads(reply)['cancel']

    request = json.loads(sys.stdin.readline())
    try:
        result = run(request, lambda *values: send('event', values=values), cancelled)
        send('result', value=result)
        return 0
    except DeviceFailure as exc:
        send('error', type='device', stage=exc.stage, device=exc.device, message=str(exc))
    except WorkerCancelled:
        send('error', type='cancelled', message='音符分析已取消')
    except (ImportError, OSError) as exc:
        send('error', type='unavailable', message=f'GAME 运行时或模型无法载入（{type(exc).__name__}）')
    except Exception as exc:
        send('error', type='failed', message=f'GAME 音符分析失败（{type(exc).__name__}），请检查模型与人声音轨')
    return 1


if __name__ == '__main__':
    sys.exit(main())
