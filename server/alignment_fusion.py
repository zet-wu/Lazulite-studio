"""Adapt Studio object envelopes to Lazulite's millisecond fusion API."""

import xml.etree.ElementTree as ET

from lazulite.alignment.japanese.fusion import Target, fuse_timings

from .amll_compatibility import ST, XML
from .time_units import parse_ttml_seconds


def previous_timings(snapshot):
    times = {}
    for node in ET.fromstring(snapshot["lyrics"]["draftTtml"]).iter():
        key = node.get(ST + "id") or node.get(XML + "id")
        if not key or not node.get("begin") or not node.get("end") or node.get(ST + "null"):
            continue
        start, end = (parse_ttml_seconds(node.get(attr)) for attr in ("begin", "end"))
        if start is not None and end is not None and start < end:
            times[key] = (round(start * 1000), round(end * 1000))
    return times


def combine(snapshot, projection, predictions, segments, notes, *, interpolation_segments=None):
    old = previous_timings(snapshot)
    predicted = {key for row in predictions.values() for key in row}
    targets = [
        Target(row["object_id"], row["line_id"], old.get(row["object_id"]))
        for row in projection["scope"]
        if row["target_ids"] or row["object_id"] in predicted
    ]
    candidates = {
        model: {
            key: (round(t["start"]["time"] * 1000), round(t["end"]["time"] * 1000))
            for key, t in timings.items()
            if t["start"] and t["end"]
        }
        for model, timings in predictions.items()
    }
    cores = [(round(s.core_start * 1000), round(s.core_end * 1000)) for s in segments]
    intervals = [(round(n["onset_ms"]), round(n["offset_ms"])) for n in notes or ()]
    result, review = fuse_timings(
        targets, candidates, cores, intervals, interpolation_segments=interpolation_segments
    )

    def endpoint(value):
        return {"time": value / 1000, "source": "fusion"}

    timings = {item.id: {"start": None, "end": None} for item in targets}
    for key, (a, b) in result.items():
        timings[key] = {"start": endpoint(a), "end": endpoint(b)}
    return timings, review
