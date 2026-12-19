"""Project-only karaoke data. Invalid timing is editable and checked on export."""
from typing import Literal
from pydantic import BaseModel, ConfigDict, Field, StrictInt, model_validator

class Model(BaseModel):
    model_config = ConfigDict(extra='forbid')

class Group(Model):
    id: str = Field(min_length=1)
    name: str = Field(min_length=1)

class Defaults(Model):
    text: str = Field(min_length=1)
    beforeMs: StrictInt = Field(ge=0)
    wordMs: StrictInt = Field(ge=0)
    rubyMs: StrictInt = Field(ge=0)

class Before(Model):
    kind: Literal['before']
    lineId: str

class WordAnchor(Model):
    kind: Literal['word']
    lineId: str
    leftId: str
    rightId: str

class RubyAnchor(Model):
    kind: Literal['ruby']
    lineId: str
    wordId: str
    leftId: str
    rightId: str

class Cue(Model):
    id: str = Field(min_length=1)
    text: str
    anchor: Before | WordAnchor | RubyAnchor = Field(discriminator='kind')
    beginMs: StrictInt
    endMs: StrictInt

class SingerMarker(Model):
    agentIds: list[str] = Field(min_length=1)
    skip: bool
    trigger: str
    beforeImage: str
    afterImage: str
    sizeMode: Literal['Zoom', 'Fix']
    zoom: str
    noDecor: bool
    forceWipeDecor: bool
    marginLeft: StrictInt
    marginRight: StrictInt
    marginBottom: StrictInt

class SugSingerName(Model):
    outputId: str
    agentIds: list[str]
    name: str = Field(min_length=1)

class Karaoke(Model):
    sugSingerNames: list[SugSingerName] = Field(default_factory=list)
    singerMarkers: list[SingerMarker]
    groups: list[Group]
    lineGroups: dict[str, str]
    defaults: Defaults
    cues: list[Cue]
    outputs: list[str]
    offsets: dict[str, StrictInt]

    @model_validator(mode='after')
    def identities(self):
        import json
        keys = [tuple(sorted(marker.agentIds)) for marker in self.singerMarkers]
        if len(set(keys)) != len(keys) or any(not all(marker.agentIds) or len(set(marker.agentIds)) != len(marker.agentIds) for marker in self.singerMarkers):
            raise ValueError('invalid singer marker identities')
        names = [(item.outputId, tuple(sorted(item.agentIds))) for item in self.sugSingerNames]
        if len(set(names)) != len(names) or any(not all(item.agentIds) or len(set(item.agentIds)) != len(item.agentIds) for item in self.sugSingerNames):
            raise ValueError('invalid SUG singer identities')
        groups = {g.id for g in self.groups}
        if len(groups) != len(self.groups) or len({c.id for c in self.cues}) != len(self.cues):
            raise ValueError('duplicate karaoke identity')
        if any(abs(offset) > 9007199254740991 for offset in self.offsets.values()):
            raise ValueError('invalid karaoke offset')
        for output in [*self.outputs, *self.offsets, *(item.outputId for item in self.sugSingerNames)]:
            parts = json.loads(output)
            if not isinstance(parts, list) or len(parts) != 3 or not all(isinstance(p, str) for p in parts) or parts[1] not in ['body', 'translation', 'romanization']:
                raise ValueError('invalid karaoke output')
        return self


def initial_karaoke(ttml):
    import xml.etree.ElementTree as ET
    from .amll_compatibility import TT, XML, ST, p_backgrounds, is_standalone_bg
    root = ET.fromstring(ttml)
    groups = {}
    for node in root.iter(TT+'p'):
        key = node.get(ST+'id') or node.get(XML+'id')
        if is_standalone_bg(node):
            bgs = p_backgrounds(node)
            if len(bgs) == 1:
                if key: groups[key] = 'background'
            else:
                for bg in bgs:
                    bg_key = bg.get(ST+'id') or bg.get(XML+'id')
                    if bg_key: groups[bg_key] = 'background'
            continue
        if key: groups[key] = 'main'
        for bg in p_backgrounds(node):
            bg_key = bg.get(ST+'id') or bg.get(XML+'id')
            if bg_key: groups[bg_key] = 'background'
    return {'sugSingerNames': [], 'singerMarkers': [], 'groups': [{'id': 'main', 'name': '主歌词'}, {'id': 'background', 'name': '背景歌词'}],
            'lineGroups': groups, 'defaults': {'text': '●', 'beforeMs': 3000, 'wordMs': 500, 'rubyMs': 500},
            'cues': [], 'offsets': {}, 'outputs': ['["main","body",""]', '["background","body",""]']}
