"""Acquisition strings and shared source-audio tag parsing."""
from pathlib import Path
from mutagen import File
from mutagen.asf import ASF
from mutagen.id3 import ID3
from mutagen.mp4 import MP4
from pydantic import BaseModel, ConfigDict, Field


METADATA_KEYS = ('title', 'artist', 'album', 'composer', 'lyricist', 'arranger', 'mixer', 'producer')
_ID3_TEXT_KEYS = {
    'title': 'TIT2',
    'artist': 'TPE1',
    'album': 'TALB',
    'composer': 'TCOM',
    'lyricist': 'TEXT',
}
_ID3_ROLE_MAP = {
    'arranger': 'arranger',
    'mix': 'mixer',
    'mixer': 'mixer',
    'producer': 'producer',
}
_MP4_STANDARD_KEYS = {
    'title': '\xa9nam',
    'artist': '\xa9ART',
    'album': '\xa9alb',
    'composer': '\xa9wrt',
}
_MP4_FREEFORM_PREFIX = '----:com.apple.itunes:'
_MP4_FREEFORM_KEYS = {'lyricist', 'arranger', 'mixer', 'producer'}
_ASF_KEYS = {
    'title': 'Title',
    'artist': 'Author',
    'album': 'WM/AlbumTitle',
    'composer': 'WM/Composer',
    'lyricist': 'WM/Writer',
    'mixer': 'WM/Mixer',
    'producer': 'WM/Producer',
}


class SearchConditions(BaseModel):
    model_config = ConfigDict(extra='forbid')
    title: str = Field(max_length=2000)
    artist: str = Field(max_length=2000)
    album: str = Field(max_length=2000)


def _decode_tag_item(item: object) -> str:
    if hasattr(item, 'value') and not isinstance(item, (str, bytes, bytearray)):
        item = item.value
    if isinstance(item, (bytes, bytearray)):
        return item.decode('utf-8', errors='replace').strip()
    return str(item).strip()


def _dedupe_clean(items) -> list[str]:
    result: list[str] = []
    seen: set[str] = set()
    for raw in items:
        text = _decode_tag_item(raw)
        if text and text not in seen:
            seen.add(text)
            result.append(text)
    return result


def _as_items(value: object) -> list[object]:
    if value is None:
        return []
    if hasattr(value, 'text'):
        value = value.text
    if isinstance(value, (str, bytes, bytearray)):
        return [value]
    try:
        return list(value)
    except TypeError:
        return [value]


def _empty_metadata() -> dict[str, list[str]]:
    return {key: [] for key in METADATA_KEYS}


def _read_audio_metadata(path: Path) -> dict[str, list[str]]:
    audio = File(path)
    tags = getattr(audio, 'tags', None)
    collected = _empty_metadata()
    if not tags:
        return collected

    if isinstance(audio, MP4):
        for target, atom in _MP4_STANDARD_KEYS.items():
            collected[target].extend(_as_items(tags.get(atom)))
        for raw_key, value in tags.items():
            lower_key = str(raw_key).lower()
            if not lower_key.startswith(_MP4_FREEFORM_PREFIX):
                continue
            subkey = lower_key[len(_MP4_FREEFORM_PREFIX):]
            if subkey in _MP4_FREEFORM_KEYS:
                collected[subkey].extend(_as_items(value))
    elif isinstance(tags, ID3):
        for target, frame_id in _ID3_TEXT_KEYS.items():
            for frame in tags.getall(frame_id):
                collected[target].extend(_as_items(frame))
        for frame_id in ('TIPL', 'IPLS'):
            for frame in tags.getall(frame_id):
                for entry in getattr(frame, 'people', ()) or ():
                    if len(entry) < 2:
                        continue
                    role = _decode_tag_item(entry[0]).lower()
                    target = _ID3_ROLE_MAP.get(role)
                    if target:
                        collected[target].append(entry[1])
    elif isinstance(audio, ASF):
        lowered_map = {source.lower(): target for target, source in _ASF_KEYS.items()}
        for raw_key, value in tags.items():
            target = lowered_map.get(str(raw_key).lower())
            if target:
                collected[target].extend(_as_items(value))
    else:
        key_set = set(METADATA_KEYS)
        for raw_key, value in tags.items():
            target = str(raw_key).lower()
            if target in key_set:
                collected[target].extend(_as_items(value))

    return {key: _dedupe_clean(collected[key]) for key in METADATA_KEYS}


def source_metadata(path: Path, filename: str | None) -> dict:
    metadata = _read_audio_metadata(path)
    title = ' '.join(metadata['title']) or (Path(filename).stem if filename else '')
    artist = ' '.join(metadata['artist'])
    album = ' '.join(metadata['album'])
    return {
        'conditions': {'title': title, 'artist': artist, 'album': album},
        'metadata': metadata,
    }


def initial_conditions(path: Path, filename: str | None) -> dict:
    return source_metadata(path, filename)['conditions']


def read_conditions(c, pid):
    row = c.execute('SELECT title,artist,album FROM search_conditions WHERE project_id=?', (pid,)).fetchone()
    return dict(zip(('title', 'artist', 'album'), row or ('', '', '')))
