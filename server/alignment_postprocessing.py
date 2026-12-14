"""Object envelopes and optional end extension on the complete vocal waveform."""
from bisect import bisect_left
from math import inf, nextafter
import numpy as np


def non_silent_ends(audio):
    """FA-Kara fine RMS rule: centered 20 ms windows, 50% overlap.

    Use NumPy directly so end extension needs no additional audio dependency.
    Match float32 RMS, zero padding and the 5 ms falling-edge expansion.
    """
    mono = audio.samples.mean(axis=0)
    window = int(audio.sample_rate * .02)
    hop = window // 2
    padded = np.pad(mono, (window // 2, window // 2))
    frames = np.lib.stride_tricks.sliding_window_view(padded, window)[::hop]
    rms = np.empty(len(frames), dtype=np.float32)
    # Bound the temporary squared waveform even for long recordings.
    for offset in range(0, len(frames), 4096):
        block = frames[offset:offset + 4096]
        rms[offset:offset + len(block)] = np.sqrt(np.mean(np.square(block, dtype=np.float32), axis=1))
    active = rms > np.percentile(rms, 90) * .1
    falling = np.flatnonzero(active[:-1] & ~active[1:]) + 1
    ends = falling * hop / audio.sample_rate + .005
    if active[-1]:
        ends = np.append(ends, (len(active) - 1) * hop / audio.sample_rate)
    return np.unique(np.ceil(ends * 100) / 100).tolist()


def build_note_chains(notes, gap_s=0.04):
    chains = []
    for note in sorted(notes, key=lambda note: (note['onset_ms'], note['offset_ms'])):
        start, end = note['onset_ms'], note['offset_ms']
        if chains and start - chains[-1][1] <= gap_s * 1000:
            chains[-1] = (chains[-1][0], max(chains[-1][1], end))
        else:
            chains.append((start, end))
    return [(start / 1000, end / 1000) for start, end in chains]


def _active_chain_end(chains, start, end, limit, tol_s=0.10):
    # Include the closed tolerance edge when addition rounds one float step down.
    max_start = min(limit, nextafter(end + tol_s, inf))
    active_end = None
    for chain_start, chain_end in chains:
        if chain_start > max_start or chain_start >= limit:
            break
        if chain_end >= start:
            active_end = chain_end
    return active_end


def object_timings(result, mapping, audio, smart_extend=False, *, segments, notes=None,
                   silence_ends=None, extension_report=None):
    units = {unit.unit_id:unit for unit in result.units}
    groups = {}
    for item in mapping:
        groups.setdefault(item['object_id'], []).append(units[item['unit_id']].proposed_timing)
    timings = {}
    for key, parts in groups.items():
        starts = [p.start.time for p in parts if p.start is not None]
        ends = [p.end.time for p in parts if p.end is not None]
        timings[key] = {'start': {'time':min(starts),'source':'object_envelope'} if starts else None,
                        'end': {'time':max(ends),'source':'object_envelope'} if ends else None}
    if not smart_extend:
        return timings
    if silence_ends is None:
        silence_ends = non_silent_ends(audio)
    boundaries = sorted({segment.core_end for segment in segments})
    chains = build_note_chains(notes) if notes else []
    ordered = list(timings.values())
    object_ids = list(timings)
    for index, timing in enumerate(ordered):
        if timing['start'] is None or timing['end'] is None: continue
        start, end = timing['start']['time'], timing['end']['time']
        if not 0 <= start < end <= audio.duration: continue
        limit = min(audio.duration, next((t['start']['time'] for t in ordered[index+1:] if t['start'] is not None), audio.duration))
        if limit <= end: continue
        core_index = bisect_left(boundaries, end)
        core_cap = boundaries[core_index] if core_index < len(boundaries) else limit
        chain_end = _active_chain_end(chains, start, end, limit)
        if chain_end is not None:
            extended = max(end, min(limit, chain_end, core_cap))
            source = 'game_chain'
        else:
            rms_index = bisect_left(silence_ends, end)
            rms_cap = silence_ends[rms_index] if rms_index < len(silence_ends) else limit
            extended = min(limit, rms_cap, core_cap)
            source = 'rms_fallback'
        if extension_report is not None:
            extension_report[object_ids[index]] = {'source':source,
                'fallback_reason':'note_chain_not_matched' if chain_end is None and chains else None}
        timing['end'] = {'time':extended,'source':'smart_end_extension'}
    return timings
