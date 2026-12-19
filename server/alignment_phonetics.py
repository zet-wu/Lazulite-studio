"""Task-bound read-only phonetic evidence and bounded local CTC queries."""
import json
import shutil
import tempfile
from pathlib import Path
import xml.etree.ElementTree as ET

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator
from typing import Literal

from .atomic_file import write_atomic, fsync_directory


class PhoneticCandidate(BaseModel):
    model_config = ConfigDict(extra='forbid')
    label: str | None = Field(default=None, min_length=1)
    reading: str = Field(min_length=1, max_length=2000)


class PhoneticsQuery(BaseModel):
    model_config = ConfigDict(extra='forbid')
    detail: Literal['summary', 'anomalies', 'full'] = 'summary'
    line_ids: list[str] | None = Field(default=None, min_length=1)
    start_ms: int | None = Field(default=None, ge=0, strict=True)
    end_ms: int | None = Field(default=None, ge=0, strict=True)
    padding_ms: int = Field(default=200, ge=0, le=2000, strict=True)
    low_confidence_threshold: float = Field(default=.05, ge=0, le=1)
    candidates: list[PhoneticCandidate] | None = Field(default=None, min_length=1, max_length=5)

    @model_validator(mode='after')
    def valid_scope(self):
        window = self.start_ms is not None or self.end_ms is not None
        if window and (self.start_ms is None or self.end_ms is None or not 0 < self.end_ms - self.start_ms <= 15000):
            raise ValueError('start_ms/end_ms must specify a positive window of at most 15000 ms')
        if self.line_ids is not None:
            if window or len(set(self.line_ids)) != len(self.line_ids) or any(not key for key in self.line_ids):
                raise ValueError('line_ids must be distinct nonempty IDs and cannot accompany a time window')
        if self.detail == 'full' and (not window and not self.line_ids or self.line_ids and len(self.line_ids) > 5):
            raise ValueError('full requires a time window or at most 5 line_ids')
        if self.candidates and not (window or self.line_ids and len(self.line_ids) == 1):
            raise ValueError('candidates require one line_id or a time window')
        return self


def fail(code, message, status=409):
    raise HTTPException(status, {'code': code, 'message': message, 'retryable': False})


def persist_phonetics(root, pid, jid, acoustic, decoded, result, snapshot):
    from lazulite.alignment.japanese.phonetics import summarize_alignment_phonetics, save_emissions_cache
    evidence = summarize_alignment_phonetics(acoustic, decoded, result)
    from .amll_compatibility import TT, XML, ST, p_backgrounds, is_standalone_bg
    tree = ET.fromstring(snapshot['lyrics']['draftTtml'])
    rows = []
    for parent in tree.iter(TT + 'p'):
        bgs = p_backgrounds(parent)
        if is_standalone_bg(parent):
            if len(bgs) == 1:
                rows.append(parent)
            else:
                rows.extend(bgs)
        else:
            rows.append(parent)
            rows.extend(bgs)
    ids = [row.get(ST + 'id') or row.get(XML + 'id') for row in rows]
    order = snapshot['lineOrder'] + [key for key in ids if key not in snapshot['lineOrder']]
    numbers = {key: number for number, key in enumerate(order, 1)}
    for line in evidence['lines']:
        line['line_number'] = numbers[line['line_id']]
    parent = Path(root) / pid / 'alignment'
    parent.mkdir(parents=True, exist_ok=True)
    temporary = Path(tempfile.mkdtemp(prefix='.pending-', dir=parent))
    try:
        save_emissions_cache(temporary / 'emissions.npz', acoustic)
        write_atomic(temporary / 'phonetics.json', json.dumps(evidence, ensure_ascii=False, allow_nan=False).encode())
        temporary.rename(parent / jid)
        fsync_directory(parent)
    finally:
        if temporary.exists():
            shutil.rmtree(temporary)


def collect_phonetics(db, pid, jid=None):
    """Called after task completion, including cancellation/failure."""
    parent = db.paths.root / 'projects' / pid / 'alignment'
    with db.project_write(pid):
        with db.connect() as conn:
            rows = conn.execute("SELECT id FROM jobs WHERE project_id=? AND kind='alignment' AND status='succeeded' ORDER BY created_at DESC, id DESC", (pid,)).fetchall()
        successful = [row[0] for row in rows]
        directories = [parent / jid] if jid is not None else list(parent.iterdir())
        for directory in directories:
            if directory.name in successful:
                continue
            if directory.exists():
                shutil.rmtree(directory)
        for old in successful[10:]:
            (parent / old / 'emissions.npz').unlink(missing_ok=True)


def _low(chars, threshold):
    return [char for char in chars if char['pmax'] < threshold and char['top1_p'] >= .40 and not char['top1_is_blank']]


def inspect_phonetics(db, job, query):
    if job['kind'] != 'alignment':
        fail('invalid_job_kind', '需要 alignment 任务', 422)
    if query.candidates and job['request']['_model']['type'] == 'karatimer-nest':
        fail('model_capability_unsupported', 'Karatimer NEST 支持原生声学摘要与窗口查询，暂不支持候选读音评分', 422)
    if job['status'] != 'succeeded':
        fail('result_not_ready', '需要已成功的对齐任务')
    pid, jid = job['project_id'], job['id']
    # Readers and source replacement/retention share the project resource lock.
    with db.project_read(pid):
        parent = db.paths.root / 'projects' / pid / 'alignment' / jid
        if not (parent / 'phonetics.json').is_file():
            fail('phonetics_not_available', '此任务没有声学读音缓存，请重新运行对齐', 404)
        evidence = json.loads((parent / 'phonetics.json').read_text())
        lines = evidence['lines']
        if query.line_ids is not None:
            missing = set(query.line_ids) - {line['line_id'] for line in lines}
            if missing:
                fail('line_not_in_job', '指定行不在此任务覆盖范围内', 422)
            lines = [line for line in lines if line['line_id'] in query.line_ids]
        full = query.detail == 'full' or query.start_ms is not None or query.candidates is not None
        cache = None
        if full or query.padding_ms != evidence['padding_ms']:
            if not (parent / 'emissions.npz').is_file():
                fail('phonetics_not_available', '此任务的声学矩阵缓存已淘汰，请重新运行对齐；默认摘要仍可查询', 404)
            from lazulite.alignment.japanese.phonetics import load_emissions_cache
            cache = load_emissions_cache(parent / 'emissions.npz')
        window = _inspect_window(cache, query.start_ms, query.end_ms, query, job) if query.start_ms is not None else None
        if window is not None:
            lo, hi = window['actual_range_ms']
            lines = [line for line in lines if line['range_ms'] and line['range_ms'][0] < hi and line['range_ms'][1] > lo]
        output = []
        for line in lines:
            chars = [{**char, 'unit_id': unit['unit_id']} for unit in line['units'] for char in unit['chars']]
            low = _low(chars, query.low_confidence_threshold)
            if query.detail == 'anomalies' and not full and not low:
                continue
            row = {key: line[key] for key in ('line_id', 'line_number', 'surface_text', 'range_ms', 'expected_romaji', 'decoded_romaji')}
            row['low_chars'] = low
            if full:
                row.update(units=line['units'], mean_pmax=line['mean_pmax'], min_pmax=line['min_pmax'])
            if cache is not None and window is None:
                if line['range_ms'] is None:
                    if query.candidates:
                        fail('line_has_no_acoustic_range', '此行没有已对齐声学区间，请指定时间窗口', 422)
                    if full:
                        row.update(decoded_romaji='', decoded_peaks=[], frame_count=0, covered_ms=0)
                else:
                    start, end = line['range_ms']
                    if full:
                        if end - start > 15000:
                            fail('phonetics_window_too_large', '此行超过 15000 ms，请指定较小时间窗口', 422)
                        row.update(_inspect_window(cache, start, end, query, job))
                    else:
                        from lazulite.alignment.japanese.phonetics import decode_window_phonetics
                        row['decoded_romaji'] = decode_window_phonetics(cache, max(0, start - query.padding_ms),
                                                                       end + query.padding_ms)['decoded_romaji']
            output.append(row)
        model = job['request']['_model']
        adapter = model['type']
        is_nextfire = (
            model.get('package_id') == 'nextfire'
            if model.get('package_id') is not None
            else 'nextfire' in model['name'].lower()
        )
        response = {'schema_version': 'studio-alignment-phonetics-v1', 'project_id': pid, 'job_id': jid,
                    'detail': 'full' if full else query.detail,
                    'model': {'name': model['name'], 'adapter': adapter,
                              'input_unit': evidence.get('input_unit', 'char'),
                              'is_japanese_specialized': adapter in ('hubert-mora-ctc', 'karatimer-romajiasr', 'karatimer-nest') or adapter == 'wav2vec2-ctc' and is_nextfire},
                    'low_confidence_threshold': query.low_confidence_threshold, 'top1_min_prob': .40, 'lines': output}
        if window is not None:
            response['window'] = window
        return response


def _inspect_window(cache, start, end, query, job):
    from lazulite.alignment.japanese.phonetics import decode_window_phonetics, score_candidates_in_window
    lo, hi = max(0, start - query.padding_ms), min(round(cache.original_duration * 1000), end + query.padding_ms)
    # Padding is clipped to the same 15 s resource bound, preserving the requested span.
    if hi - lo > 15000:
        extra = 15000 - (end - start)
        lo = max(lo, start - extra // 2)
        hi = min(hi, lo + 15000)
    if lo >= hi:
        fail('phonetics_window_outside_audio', '时间窗口位于源音频范围之外', 422)
    row = {'actual_range_ms': [lo, hi], **decode_window_phonetics(cache, lo, hi)}
    if query.candidates:
        params = job['request']
        candidates = [candidate.model_dump(exclude_none=True) for candidate in query.candidates]
        # Candidates are explicit pronunciations (like saved ruby readings); particle
        # conversion applies to body text in projection, never to explicit readings.
        normalize_input = params['normalize_input'] if 'normalize_input' in params else params['latin_normalize']
        row['input_options'] = {'convert_particles': params['convert_particles'], 'normalize_input': normalize_input,
                                'strip_tone_digits': params['strip_tone_digits']}
        row['candidates'] = score_candidates_in_window(cache, lo, hi, candidates,
            latin_normalize=normalize_input, strip_tone_digits=params['strip_tone_digits'])
        for candidate in row['candidates']:
            if 'chars' in candidate:
                candidate['low_chars'] = _low(candidate['chars'], query.low_confidence_threshold)
    return row
