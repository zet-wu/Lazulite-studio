"""Persistent vocal products; cancellation is honoured between real model stages."""
from __future__ import annotations
import json
import os
import shutil
from dataclasses import asdict
from pathlib import Path
import numpy as np
from .engine import EngineUnavailable
from .time_units import milliseconds
from .runtime_devices import DeviceFailure, device_failure
from .worker_process import WorkerCancelled, WorkerProcess

VocalCancelled = WorkerCancelled

class VocalRunner:
    def __init__(self, db, root: Path, separator_factory=None, *, cleanup=True, media_lifetime=None):
        self.db, self.root = db, root
        self.root.mkdir(parents=True, exist_ok=True)
        self.separator_factory = separator_factory
        from .studio.media_lifetime import MediaLifetime
        self.media_lifetime = media_lifetime or MediaLifetime(root)
        self._worker = WorkerProcess()
        if not cleanup: return
        # Startup has no live model worker. Discard only unregistered partial products.
        with db.connect() as c:
            known = {db.paths.resolve(row[0]) for row in c.execute('SELECT directory FROM vocal_results')}
        for directory in self.root.glob('*/vocals/*'):
            if directory.is_dir() and directory.resolve() not in known: shutil.rmtree(directory)

    def close(self):
        self._worker.close()

    def run(self, project_id, asset_path, params, job_id, emit, cancelled):
        # CPU-only reanalysis shares project media; neural separation stays in the worker.
        # Injected test separators also run in-process.
        if self.separator_factory or params.get('_reuse_vocal_id') and params.get('_reuse_backing_id'):
            return self.run_in_process(project_id, asset_path, params, job_id, emit, cancelled)
        return self._worker.run({'database': str(Path(self.db.path).resolve()), 'root': str(self.root.resolve()),
            'project_id': project_id, 'asset_path': str(Path(asset_path).resolve()), 'params': params, 'job_id': job_id}, emit, cancelled)

    def run_in_process(self, project_id, asset_path, params, job_id, emit, cancelled):
        with self.media_lifetime.use(project_id) as media:
            waveforms = {}
            result = self._run_in_process(project_id, asset_path, params, job_id, emit, cancelled, media, waveforms)
            if params.get('extract_backing'):
                backing = self._run_backing(project_id, asset_path, params, job_id + '-backing', emit, cancelled, media, waveforms)
                result['backing_analysis_id'] = backing['backing_analysis_id']
                row, metadata = self.get(project_id, result['analysis_id'])
                if row['status'] != 'ready':
                    self._analyze(project_id, metadata, self.db.paths.resolve(row['directory']), emit, cancelled, media)
            return result

    def _run_in_process(self, project_id, asset_path, params, job_id, emit, cancelled, media, waveforms):
        from .vocal_audio import encode_vocals, asset, FORMAT
        try:
            import soundfile as sf
        except ImportError as exc:
            raise EngineUnavailable('缺少人声依赖，请安装 requirements-vocal.txt') from exc
        from lazulite.audio.io import decode_audio
        from lazulite.models.audio import AudioBuffer
        def boundary():
            if cancelled(): raise VocalCancelled()
        boundary()
        result_id = job_id
        with self.db.connect() as c:
            registered = c.execute('SELECT * FROM vocal_results WHERE id=? AND project_id=?', (result_id, project_id)).fetchone()
        if registered is not None:
            # Device retries keep this job ID, including forced separation jobs.
            metadata = json.loads(registered['metadata_json'])
            if params.get('extract_backing'):
                samples, rate = self.resolve_vocal_audio(project_id, metadata)
                waveforms[params.get('model_id', params.get('_vocal_model', {}).get('type', 'demucs'))] = AudioBuffer(
                    samples.T / metadata['gain'], rate, params['asset_id'])
                return self.result(project_id, metadata)
            if registered['status'] == 'ready': return self.result(project_id, metadata)
            return self._analyze(project_id, metadata, self.db.paths.resolve(registered['directory']), emit, cancelled, media)
        directory = self.root / project_id / 'vocals' / result_id
        directory.mkdir(parents=True, exist_ok=True)
        vocal_path = directory / 'vocals.m4a'
        settings = {'source_asset_id':params['asset_id'], 'model':params['_vocal_model']['type'], 'config':{k:v for k,v in params['_vocal_model']['config'].items() if k != 'model_repo'}} if params.get('_vocal_model') else self.generation_settings(params['asset_id'], params['model_name'], params['device'])
        reuse = None
        if params.get('retry_analysis_id') or params.get('_reuse_vocal_id'):
            row, candidate = self.get(project_id, params.get('retry_analysis_id') or params['_reuse_vocal_id'])
            if not self.audio_available(project_id, candidate): raise ValueError('复用的人声音频已不可用，请重新发起任务')
            if row['source_asset_id'] != params['asset_id']: raise ValueError('人声来源不匹配')
            reuse = (row, candidate)
        elif not params.get('upload_id') and not params.get('force_separation'):
            reuse = self._find_reusable(project_id, params['asset_id'], params.get('model_id'))
        if reuse:
            row, metadata = reuse
            if not params.get('retry_analysis_id') and row['status'] == 'ready':
                boundary()
                return self.result(project_id, metadata)
            vocal_path = self.audio_path(project_id, metadata)
            audio_id = metadata['audio_result_id']
            for key in ('segments', 'diagnostics', 'analysis_config', 'energy_hop_ms'):
                metadata.pop(key, None)
            metadata.update(id=result_id, audio_result_id=audio_id)
            with self.db.transaction() as c:
                c.execute('INSERT INTO vocal_results VALUES(?,?,?,?,?,?)', (result_id, project_id, params['asset_id'], 'separated', self.db.paths.store(directory), json.dumps(metadata)))
        else:
            if params.get('upload_id'):
                from .vocal_offset import shift_samples, decode_stereo
                emit('stage', 'preparing')
                upload = decode_stereo(params['_upload_path'], trim_padding=True)
                source = decode_stereo(asset_path)
                vocals = AudioBuffer(shift_samples(upload, source.shape[1], 48000, params['offset_ms']), 48000, params['asset_id'])
                description = {'model': 'uploaded', 'config': {}}
                audio = source
                del upload, source
            else:
                emit('stage', 'separating')
                try:
                    from lazulite.audio.separation import DemucsSeparator, DemucsConfig
                    from .vocal_models import separator_for
                    separator = self.separator_factory() if self.separator_factory else separator_for(params['_vocal_model'], params['device']) if params.get('_vocal_model') else DemucsSeparator(DemucsConfig(model_name=params['model_name'], device=params['device'], model_repo=os.getenv('STUDIO_DEMUCS_REPO')))
                    audio = decode_audio(asset_path, sample_rate=44100, channels=2)
                    vocals = separator.separate(audio)
                    if params.get('extract_backing'):
                        waveforms[params.get('model_id', params.get('_vocal_model', {}).get('type', 'demucs'))] = vocals
                    if vocals.sample_rate != audio.sample_rate or vocals.samples.shape != audio.samples.shape:
                        raise ValueError('分离必须保持 44.1 kHz 立体声采样时钟与长度')
                    description = {'model': params['model_name'], 'config': {k:v for k,v in asdict(separator.config).items() if k != 'model_repo'}}
                    if params.get('_vocal_model', {}).get('configuration_yaml'):
                        description['configuration_yaml'] = params['_vocal_model']['configuration_yaml']
                except (ImportError, OSError, RuntimeError) as exc:
                    if device_failure(exc, params['device']): raise DeviceFailure('vocal', params['device']) from exc
                    raise EngineUnavailable('人声模型加载或计算失败，请检查包内模型、依赖及输入音频') from exc
                finally:
                    if 'separator' in locals(): separator.close()
            if not np.isfinite(vocals.samples).all(): raise ValueError('分离人声包含非有限样本')
            peak = float(np.max(np.abs(vocals.samples), initial=0))
            gain = min(1.0, (1 - 2 ** -15) / peak) if peak else 1.0
            encoded = encode_vocals(vocal_path, vocals.samples, vocals.sample_rate, gain)
            metadata = {'id': result_id, 'source_asset_id': params['asset_id'], 'model': description,
                        'gain': gain, 'peak_before_gain': peak, 'sample_rate': vocals.sample_rate,
                        'channels': vocals.samples.shape[0], 'frames': vocals.samples.shape[1],
                        'duration_ms': milliseconds(vocals.duration), 'format': FORMAT,
                        'track_role': 'vocal', 'analysis_version': 'lazulite-vocal-core-v2-main-rms', 'runtime': {'numpy': np.__version__, 'soundfile': sf.__version__}}
            metadata.update(encoded, audio_result_id=result_id, generation_settings=settings)
            if params.get('upload_id'):
                metadata.update(source_kind='upload', original_filename=params['upload_name'], offset_ms=params['offset_ms'], track_role=params.get('track_role', 'vocal'))
                if metadata['track_role'] == 'backing': metadata['backing_config'] = {'stft_mid': False}
                Path(params['_upload_path']).unlink(missing_ok=True)
            else:
                metadata['source_kind'] = params.get('_vocal_model', {}).get('type', 'demucs')
                metadata['execution_device'] = params['device']
            del audio, vocals
            decoded = media.playback_proxy(asset(vocal_path, metadata))
            metadata['decoded_frames'] = decoded.decoded_frames
            metadata['padding_frames'] = decoded.decoded_frames - metadata['frames']
            with self.db.transaction() as c:
                c.execute('INSERT INTO vocal_results VALUES(?,?,?,?,?,?)', (result_id, project_id, params['asset_id'], 'separated', self.db.paths.store(directory), json.dumps(metadata)))
        if params.get('extract_backing'): return self.result(project_id, metadata)
        return self._analyze(project_id, metadata, directory, emit, cancelled, media)

    def _analyze(self, project_id, metadata, directory, emit, cancelled, media):
        if cancelled(): raise VocalCancelled()
        emit('stage', 'analyzing')
        from .vocal_audio import asset, analysis_samples
        from lazulite.audio.activity import analyze_vocals, build_activity_profile, VocalConfig
        from lazulite.models.audio import AudioBuffer
        import soundfile as sf
        import scipy
        decoded = media.playback_proxy(asset(self.audio_path(project_id, metadata), metadata))
        samples, rate = analysis_samples(decoded), decoded.rate
        audio = AudioBuffer(samples.T, rate, metadata['source_asset_id'])
        metadata.update(analysis_version='lazulite-vocal-core-v2-main-rms', runtime={'numpy': np.__version__, 'soundfile': sf.__version__, 'scipy': scipy.__version__})
        config = VocalConfig(center_bias=metadata.get('track_role', 'vocal') != 'backing')
        # Public Lazulite profile: centered frames of its main-vocal signal.
        # main_rms has no temporal smoothing; activity/split_activity are different
        # normalized, smoothed curves and are not the Studio energy display.
        profile = build_activity_profile(audio, config=config)
        analysis = analyze_vocals(audio, config=config, profile=profile)
        np.save(directory / 'energy.npy', profile['main_rms'].astype(np.float32), allow_pickle=False)
        del profile
        metadata.update({'segments': [{'id': s.id, 'beginMs': milliseconds(s.core_start), 'endMs': milliseconds(s.core_end)} for s in analysis.segments],
                         'diagnostics': list(analysis.diagnostics), 'analysis_config': asdict(config), 'energy_hop_ms': config.hop_length * 1000 / rate})
        if cancelled(): raise VocalCancelled()
        with self.db.transaction() as c:
            c.execute("UPDATE vocal_results SET status='ready',metadata_json=? WHERE id=?", (json.dumps(metadata, ensure_ascii=False), metadata['id']))
        return self.result(project_id, metadata)

    @staticmethod
    def result(project_id, metadata):
        backing = metadata.get('track_role') == 'backing'
        return {'kind': 'vocal', 'analysis_id': None if backing else metadata['id'], 'backing_analysis_id': metadata['id'] if backing else None, 'binding': {'project_id': project_id, 'asset_id': metadata['source_asset_id']}, 'engine': metadata['model']}

    def _find_reusable(self, project_id, asset_id, model_type=None):
        with self.db.connect() as c:
            rows = c.execute('SELECT * FROM vocal_results WHERE project_id=? AND source_asset_id=? ORDER BY rowid DESC', (project_id, asset_id)).fetchall()
        for row in rows:
            candidate = json.loads(row['metadata_json'])
            if candidate.get('track_role', 'vocal') != 'vocal': continue
            if model_type is not None and model_type not in (candidate.get('source_kind'), candidate.get('generation_settings', {}).get('model')): continue
            if candidate.get('source_kind') != 'upload' and self.audio_available(project_id, candidate):
                return row, candidate
        return None

    def reusable(self, project_id, asset_id, model_type=None):
        found = self._find_reusable(project_id, asset_id, model_type)
        return found[1]['id'] if found else None

    def generation_settings(self, asset_id, model_name=None, device=None):
        from lazulite.audio.separation import DemucsConfig
        config=asdict(DemucsConfig(model_name=model_name or os.getenv('STUDIO_VOCAL_MODEL','htdemucs'),
                                 device=device or os.getenv('STUDIO_COMPUTE_DEVICE','cpu')))
        config.pop('model_repo', None)
        config.pop('device', None)
        return {'source_asset_id':asset_id,'config':config,'audio_format':'M4A AAC-LC 192k',
                'generation_recipe':'demucs-44100-stereo-aac-v2'}

    def audio_path(self, project_id, metadata):
        owner, _ = self.get(project_id, metadata['audio_result_id'])
        return self.db.paths.resolve(owner['directory']) / 'vocals.m4a'

    def audio_available(self, project_id, metadata):
        from .vocal_audio import available
        return available(self.audio_path(project_id, metadata), metadata)

    def resolve_vocal_audio(self, project_id, metadata):
        from .vocal_audio import asset, analysis_samples
        with self.media_lifetime.use(project_id) as media:
            proxy = media.playback_proxy(asset(self.audio_path(project_id, metadata), metadata))
            return analysis_samples(proxy), proxy.rate

    decoded_audio = resolve_vocal_audio

    def find_backing(self, project_id, asset_id, config):
        with self.db.connect() as c:
            rows = c.execute('SELECT metadata_json FROM vocal_results WHERE project_id=? AND source_asset_id=? ORDER BY rowid DESC', (project_id, asset_id)).fetchall()
        for row in rows:
            candidate = json.loads(row[0])
            previous = candidate.get('backing_config', {})
            if candidate.get('track_role') == 'backing' and all(previous.get(key) == config[key] for key in ('lead_model', 'vocal_model')) and self.audio_available(project_id, candidate):
                return candidate
        return None

    def _run_backing(self, project_id, asset_path, params, result_id, emit, cancelled, media, waveforms):
        from lazulite.audio.io import decode_audio
        from lazulite.models.audio import AudioBuffer
        from .vocal_audio import encode_vocals, FORMAT
        from .vocal_models import separator_for, check_snapshot
        def boundary():
            if cancelled(): raise VocalCancelled()
        def separate(model, audio):
            try:
                separator = self.separator_factory() if self.separator_factory else separator_for(params['_backing_models'][model], params['device'])
                try: return separator.separate(audio)
                finally: separator.close()
            except (ImportError, OSError, RuntimeError) as exc:
                if device_failure(exc, params['device']): raise DeviceFailure('vocal', params['device']) from exc
                raise EngineUnavailable('背景模型加载或计算失败，请检查模型、设备及输入音频') from exc
        boundary()
        config = {key: params['backing_' + key] for key in ('lead_model', 'vocal_model', 'stft_mid', 'mid_weight')}
        directory = self.root / project_id / 'vocals' / result_id
        directory.mkdir(parents=True, exist_ok=True)
        reused = self.find_backing(project_id, params['asset_id'], config) if not params.get('force_separation') else None
        if reused:
            metadata = {**reused, 'id': result_id, 'backing_config': config}
        else:
            emit('stage', 'separating_backing')
            for model in params.get('_backing_models', {}).values(): check_snapshot(model)
            mix = decode_audio(asset_path, sample_rate=44100, channels=2)
            lead = waveforms.get(config['lead_model'])
            if lead is None:
                existing = self._find_reusable(project_id, params['asset_id'], config['lead_model']) if not params.get('force_separation') else None
                if existing and existing[1]['sample_rate'] == 44100:
                    samples, rate = self.resolve_vocal_audio(project_id, existing[1])
                    # Stored AAC gain is undone before sample-wise subtraction.
                    lead = AudioBuffer(samples.T / existing[1]['gain'], rate, params['asset_id'])
                    config['lead_result_id'] = existing[1]['id']
                else:
                    lead = separate(config['lead_model'], mix)
            if lead.sample_rate != 44100 or lead.samples.shape != mix.samples.shape:
                raise ValueError('主唱分离必须保持 44.1 kHz 立体声采样时钟与长度')
            boundary()
            karaoke = AudioBuffer(mix.samples - lead.samples, 44100, mix.source_id)
            backing = separate(config['vocal_model'], karaoke)
            if backing.sample_rate != 44100 or backing.samples.shape != mix.samples.shape or not np.isfinite(backing.samples).all():
                raise ValueError('背景分离必须保持有限的 44.1 kHz 立体声采样与长度')
            peak = float(np.max(np.abs(backing.samples), initial=0))
            gain = min(1., (1 - 2 ** -15) / peak) if peak else 1.
            encoded = encode_vocals(directory / 'vocals.m4a', backing.samples, 44100, gain)
            metadata = {'id': result_id, 'audio_result_id': result_id, 'source_asset_id': params['asset_id'],
                        'track_role': 'backing', 'backing_config': config, 'source_kind': config['vocal_model'],
                        'model': {'model': config['vocal_model'], 'config': config}, 'gain': gain, 'peak_before_gain': peak,
                        'sample_rate': 44100, 'channels': 2, 'frames': backing.samples.shape[1],
                        'duration_ms': milliseconds(backing.duration), 'format': FORMAT, **encoded}
        with self.db.transaction() as c:
            c.execute('INSERT INTO vocal_results VALUES(?,?,?,?,?,?)', (result_id, project_id, params['asset_id'], 'separated', self.db.paths.store(directory), json.dumps(metadata)))
        return self._analyze(project_id, metadata, directory, emit, cancelled, media)

    def get(self, project_id, result_id):
        with self.db.connect() as c:
            row = c.execute('SELECT * FROM vocal_results WHERE id=? AND project_id=?', (result_id, project_id)).fetchone()
        if not row: raise KeyError(result_id)
        return row, json.loads(row['metadata_json'])

    def clean_unregistered(self, project_id, result_id):
        for identity in (result_id, result_id + '-backing'):
            with self.db.connect() as c:
                found = c.execute('SELECT 1 FROM vocal_results WHERE id=?', (identity,)).fetchone()
            directory = self.root / project_id / 'vocals' / identity
            if not found and directory.is_dir(): shutil.rmtree(directory)
