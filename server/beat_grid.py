"""Read-only tempo proposals on the source-audio timeline."""
from math import sqrt
import xml.etree.ElementTree as ET

import numpy as np
from fastapi import APIRouter, Depends, Query
from scipy.signal import find_peaks

from .studio.media import MediaError
from .time_units import try_parse_media_seconds

MIN_BPM = 30
MAX_BPM = 300
_TABLE_SIZE = 4096
_PHASE_TABLE = np.exp(2j * np.pi * np.arange(_TABLE_SIZE) / _TABLE_SIZE)


def _periodicity(times, weights, tempos):
    """Evaluate irregularly sampled onsets in batches using a phase lookup."""
    scores = []
    for batch in np.array_split(tempos, max(1, (len(tempos) + 63) // 64)):
        phases = np.rint(np.outer(batch, times) * (_TABLE_SIZE / 60000)).astype(np.int64)
        scores.extend(np.abs((_PHASE_TABLE[phases % _TABLE_SIZE] * weights).sum(axis=1)))
    return np.asarray(scores) / weights.sum()


def _tempo_peaks(times, weights, low, high, limit):
    step = min(.25, 24000 / max(times[-1] - times[0], 1))
    coarse = np.linspace(low, high, int(np.ceil((high - low) / step)) + 1)
    strengths = _periodicity(times, weights, coarse)
    peaks = find_peaks(np.r_[-1, strengths, -1])[0] - 1
    selected = peaks[np.argsort(strengths[peaks])[::-1][:limit]]
    refined = []
    for index in selected:
        lo, hi = max(low, coarse[index] - step), min(high, coarse[index] + step)
        fine = np.arange(int(np.ceil(lo * 100)), int(np.floor(hi * 100)) + 1) / 100
        scores = _periodicity(times, weights, fine)
        best = int(np.argmax(scores))
        refined.append((float(fine[best]), float(scores[best])))
    return sorted(refined, key=lambda item: (-item[1], item[0]))


def fit_phase(bpm, times_ms, weights=None):
    """Fit a periodic phase and return its canonical offset in one quarter note."""
    if len(times_ms) < 3:
        return None
    period = 60000 / bpm
    angles = 2 * np.pi * (np.asarray(times_ms) % period) / period
    weights = np.ones(len(angles)) if weights is None else weights
    vector = np.sum(weights * np.exp(1j * angles)) / np.sum(weights)
    strength = abs(vector)
    if strength < .10:
        return None
    seed = np.angle(vector)

    # Golden-section refinement within the peak of the periodic objective.
    left, right = seed - np.pi / 4, seed + np.pi / 4
    ratio = (sqrt(5) - 1) / 2
    objective = lambda phase: float(np.sum(weights * np.cos(angles - phase)))
    a, b = right - ratio * (right - left), left + ratio * (right - left)
    score_a, score_b = objective(a), objective(b)
    for _ in range(24):
        if score_a < score_b:
            left, a, score_a = a, b, score_b
            b = left + ratio * (right - left)
            score_b = objective(b)
        else:
            right, b, score_b = b, a, score_a
            a = right - ratio * (right - left)
            score_a = objective(a)
    offset = ((left + right) / (4 * np.pi) * period) % period
    rounded = round(float(offset), 2)
    return {'grid_offset_ms': rounded if rounded < period else 0.0, 'strength': round(float(strength), 4)}


def estimate_beats(minimum, maximum, bucket_ms):
    energy = np.maximum(np.abs(minimum), np.abs(maximum))
    empty = {'candidates': [], 'stability': {'status': 'insufficient_evidence', 'windows': []}}
    if len(energy) * bucket_ms < 3000 or np.max(energy, initial=0) < .005:
        return empty
    onset = np.maximum(0, np.diff(np.log1p(20 * energy), prepend=0))
    threshold = max(.015, float(np.percentile(onset, 85)) * .45)
    indices = find_peaks(np.r_[0, onset, 0], height=threshold, distance=max(1, 45 // bucket_ms))[0] - 1
    if len(indices) < 6:
        return empty
    times, weights = (indices + .5) * bucket_ms, onset[indices]
    peaks = _tempo_peaks(times, weights, MIN_BPM, MAX_BPM, 8)
    if not peaks or peaks[0][1] < .12:
        return empty
    candidates = []
    for bpm, strength in peaks[:5]:
        phase = fit_phase(bpm, times, weights)
        candidates.append({'bpm': bpm, 'strength': round(strength, 4),
                           'grid_offset_ms': phase['grid_offset_ms'] if phase else None,
                           'half_bpm': round(bpm / 2, 2) if bpm / 2 >= MIN_BPM else None,
                           'double_bpm': round(bpm * 2, 2) if bpm * 2 <= MAX_BPM else None})

    anchor = candidates[0]['bpm']
    windows = []
    for start in range(0, max(0, int(len(energy) * bucket_ms) - 11999), 6000):
        included = (times >= start) & (times < start + 12000)
        if np.count_nonzero(included) < 6:
            continue
        local = _tempo_peaks(times[included], weights[included], max(MIN_BPM, anchor * .75),
                             min(MAX_BPM, anchor * 1.25), 2)
        if local and local[0][1] >= .20:
            windows.append({'start_ms': start, 'end_ms': start + 12000, 'bpm': local[0][0]})
    status = 'insufficient_evidence'
    if len(windows) >= 2:
        spread = max(item['bpm'] for item in windows) - min(item['bpm'] for item in windows)
        status = 'drifting' if spread > max(2, anchor * .025) else 'stable'
    return {'candidates': candidates, 'stability': {'status': status, 'windows': windows}}


def _line_onsets(snapshot):
    from .amll_compatibility import TT, TM, RUBY
    root = ET.fromstring(snapshot['lyrics']['draftTtml'])
    onsets = set()
    for line in root.iter(TT + 'p'):
        # Prefer the first timed body word. A line envelope may include an
        # instrumental lead-in, and background/translation cues are independent.
        words = (child for child in line if child.tag == TT + 'span' and
                 child.get(TM + 'role', '') in ('', 'expletive') and child.get(RUBY) != 'text')
        word_onsets = [time for node in words if (time := try_parse_media_seconds(node.get('begin'))) is not None]
        onset = min(word_onsets) if word_onsets else try_parse_media_seconds(line.get('begin'))
        if onset is not None:
            onsets.add(onset * 1000)
    return sorted(onsets)


def beat_grid_router(db, revisions, *, auth, fail, asset_for, asset_model, media_lifetime):
    router = APIRouter()

    @router.get('/projects/{pid}/beat-grid/estimate')
    def estimate(pid: str, asset_id: str, _=Depends(auth)):
        with db.project_read(pid):
            _, source = asset_for(pid)
            if not source:
                fail('audio_not_found', '上传音乐后可用', 404)
            if source[0] != asset_id:
                fail('source_conflict', '源音频已改变，请重新加载项目', 409)
            try:
                with media_lifetime.use(pid) as media:
                    peaks = media.peaks(asset_model(source, pid), level=0, start_ms=0, end_ms=10**12)
            except MediaError as exc:
                fail('beat_grid_audio_invalid', str(exc), 422)
        return {'schema_version': 'studio-beat-estimate-v1', 'asset_id': asset_id,
                **estimate_beats(peaks.minimum, peaks.maximum, peaks.bucket_ms)}

    @router.get('/projects/{pid}/beat-grid/fit')
    def fit(pid: str, revision: str, bpm: float = Query(ge=MIN_BPM, le=MAX_BPM), _=Depends(auth)):
        try:
            current, snapshot, asset_id = revisions.read_bound(pid)
        except KeyError:
            fail('project_not_found', 'project or revision not found', 404)
        if current != revision:
            fail('revision_conflict', '项目已在其他页面更新，请重新读取项目', 412)
        onsets = _line_onsets(snapshot)
        return {'schema_version': 'studio-beat-fit-v1', 'revision': current, 'asset_id': asset_id,
                'bpm': bpm, 'onset_count': len(onsets), 'phase': fit_phase(bpm, onsets)}

    return router
