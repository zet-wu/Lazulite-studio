import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseLyricTtml, serializeLyricTtml } from '../src/adapters/ttml/lyric-codec';
import { createLyricEditorState, executeLyricCommand, undoLyricCommand } from './helpers/project-history';
import { createLine, createLyricDocument, lineText, rubyReading } from '../src/domain/lyric-document';
import { shiftLineTimes } from '../src/domain/batch-editing';

const simple = '<tt xmlns="http://www.w3.org/ns/ttml" xmlns:tts="http://www.w3.org/ns/ttml#styling"><body><p xml:id="line-1">今日も歌う</p></body></tt>';

describe('semantic TTML codec', () => {
  const trackSemantics = (document: ReturnType<typeof parseLyricTtml>) => document.romanizationTracks.map((track) => ({
    language: track.language,
    contents: track.contents.map((content) => content.kind === 'plain'
      ? { lineId: content.lineId, kind: content.kind, text: content.text }
      : { lineId: content.lineId, kind: content.kind, units: content.units.map(({ text, beginMs, endMs }) => ({ text, beginMs, endMs })) }),
  }));

  it.each(['multitrack', 'ruby-romanization'])('roundtrips %s track order, references, units, timing and spaces', (name) => {
    const imported = parseLyricTtml(readFileSync(`../tests/fixtures/ttml/${name}.ttml`, 'utf8'));
    if (name === 'ruby-romanization') {
      expect(imported.romanizationTracks).toHaveLength(1);
      expect(imported.romanizationTracks[0].contents).toHaveLength(38);
      expect(imported.romanizationTracks[0].contents.flatMap((content) => content.kind === 'timed' ? content.units : [])).toHaveLength(355);
      const l4 = imported.romanizationTracks[0].contents.find((content) => content.lineId === 'L4');
      expect(l4?.kind).toBe('timed');
      if (l4?.kind === 'timed') {
        expect(l4.units).toHaveLength(9);
        expect(l4.units.slice(0, 2)).toMatchObject([{ text: 'ko ', beginMs: 129983 }, { text: 'na ' }]);
      }
    } else {
      expect(imported.romanizationTracks.map((track) => track.language)).toEqual(['ja-Latn', 'ja-Latn', 'ja-Hira']);
      expect(imported.romanizationTracks.map((track) => track.contents.length)).toEqual([2, 1, 2]);
    }
    for (const draft of [true, false]) {
      const reopened = parseLyricTtml(serializeLyricTtml(imported, { draft }));
      expect(trackSemantics(reopened)).toEqual(trackSemantics(imported));
      if (draft) expect(reopened.romanizationTracks).toEqual(imported.romanizationTracks);
    }
  });

  it('imports, splits 注音, edits a neighboring word, undoes, saves and reopens', () => {
    const imported = parseLyricTtml(simple);
    const lineId = imported.lines[0].id;
    const firstId = imported.lines[0].words[0].id;
    let state = createLyricEditorState(imported);
    state = executeLyricCommand(state, { type: 'split-word', lineId, wordId: firstId, at: 2, newWordId: 'word-rest' });
    state = executeLyricCommand(state, { type: 'add-ruby', lineId, wordId: firstId, reading: 'きょう', rubyId: 'ruby-main' });
    state = executeLyricCommand(state, { type: 'split-ruby', lineId, wordId: firstId, rubyId: 'ruby-main', at: 2, newRubyId: 'ruby-tail' });
    state = executeLyricCommand(state, { type: 'edit-word', lineId, wordId: 'word-rest', text: 'も唄う' });
    state = undoLyricCommand(state);
    const saved = serializeLyricTtml(state.present, { draft: true });
    const reopened = parseLyricTtml(saved);
    expect(reopened.lines[0].words.map((word) => word.id)).toEqual([firstId, 'word-rest']);
    expect(lineText(reopened.lines[0])).toBe('今日も歌う');
    expect(reopened.lines[0].words[0].rubyUnits.map((unit) => unit.reading)).toEqual(['きょ', 'う']);
    expect(rubyReading(reopened.lines[0].words[0])).toBe('きょう');
    expect(reopened.lines[0].beginMs).toBeNull();
  });

  it('keeps relative line, word and 注音 times in milliseconds', () => {
    const xml = '<tt xmlns="http://www.w3.org/ns/ttml" xmlns:tts="http://www.w3.org/ns/ttml#styling"><body><div begin="1.5s"><p xml:id="relative" begin="250ms" end="2s"><span begin="0s" end="1s" tts:ruby="container"><span tts:ruby="base">今日</span><span tts:ruby="text"><span begin="0s" end="500ms">きょ</span><span begin="500ms" end="1s">う</span></span></span></p></div></body></tt>';
    const document = parseLyricTtml(xml);
    expect(document.lines[0]).toMatchObject({ beginMs: 1750, endMs: 3500 });
    expect(document.lines[0].words[0]).toMatchObject({ beginMs: 1750, endMs: 2750 });
    expect(document.lines[0].words[0].rubyUnits.map((unit) => [unit.beginMs, unit.endMs])).toEqual([[1750, 2250], [2250, 2750]]);
    const reopened = parseLyricTtml(serializeLyricTtml(document, { draft: true }));
    expect(reopened.lines[0].words[0].rubyUnits.map((unit) => [unit.beginMs, unit.endMs])).toEqual([[1750, 2250], [2250, 2750]]);
  });

  it('imports AMLL generator namespaces and absolute minute timestamps without shifting words', () => {
    const xml = '<tt xmlns="http://www.w3.org/ns/ttml" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:amll="http://www.example.com/ns/amll" itunes:timing="Word"><head xmlns=""><metadata><ttm:agent type="person" xml:id="v1"/><iTunesMetadata xmlns="http://music.apple.com/lyric-ttml-internal"><transliterations><transliteration><text for="L1"><span begin="2:09.983" end="2:10.500">yuki</span></text></transliteration></transliterations></iTunesMetadata><amll:meta key="musicName" value="Test"/></metadata></head><body xmlns="" dur="2:11.000"><div begin="2:09.000" end="2:11.000"><p begin="2:09.983" end="2:10.500" itunes:key="L1" ttm:agent="v1"><span begin="2:09.983" end="2:10.500">雪</span></p></div></body></tt>';
    const imported = parseLyricTtml(xml);
    expect(imported.lines[0]).toMatchObject({ beginMs: 129983, endMs: 130500, agentRefs: ['v1'] });
    expect(imported.lines[0].words[0]).toMatchObject({ text: '雪', beginMs: 129983, endMs: 130500 });
    expect(imported.romanizationTracks[0].contents[0]).toMatchObject({ lineId: 'L1', kind: 'timed', units: [{ text: 'yuki', beginMs: 129983, endMs: 130500 }] });
    expect(imported.metadata.title).toEqual(['Test']);
    const reopened = parseLyricTtml(serializeLyricTtml(imported));
    expect(reopened.lines[0].words[0].beginMs).toBe(129983);
    expect(reopened.romanizationTracks[0].contents[0]).toMatchObject({ lineId: 'L1', kind: 'timed', units: [{ text: 'yuki' }] });
  });

  it('preserves finer AMLL transliteration timing as a separate track', () => {
    const xml = '<tt xmlns="http://www.w3.org/ns/ttml" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" itunes:timing="Word"><head xmlns=""><metadata><iTunesMetadata xmlns="http://music.apple.com/lyric-ttml-internal"><transliterations><transliteration xml:lang="ja-Latn"><text for="L1"><span begin="2:09.983" end="2:10.161">ko </span><span begin="2:10.162" end="2:10.346">na </span></text></transliteration></transliterations></iTunesMetadata></metadata></head><body xmlns="" dur="2:11.000"><div begin="2:09.000" end="2:11.000"><p begin="2:09.984" end="2:10.347" itunes:key="L1"><span begin="2:09.984" end="2:10.347">粉</span></p></div></body></tt>';
    const imported = parseLyricTtml(xml);
    expect(imported.romanizationTracks[0].language).toBe('ja-Latn');
    expect(imported.romanizationTracks[0].contents[0]).toMatchObject({ kind: 'timed', units: [
      { text: 'ko ', beginMs: 129983, endMs: 130161 },
      { text: 'na ', beginMs: 130162, endMs: 130346 },
    ] });
    expect(parseLyricTtml(serializeLyricTtml(imported, { draft: true })).romanizationTracks).toEqual(imported.romanizationTracks);
    const shifted = shiftLineTimes(imported, ['L1'], 1000);
    expect(shifted.type).toBe('replace-document');
    if (shifted.type === 'replace-document' && shifted.document.romanizationTracks[0].contents[0].kind === 'timed') expect(shifted.document.romanizationTracks[0].contents[0].units[0].beginMs).toBe(130983);
  });

  it('keeps full clock timestamps absolute when AMLL timing is absent', () => {
    const xml = '<tt xmlns="http://www.w3.org/ns/ttml"><body><div begin="00:00:01.000"><p begin="00:00:01.000" end="00:00:02.000">Test</p></div></body></tt>';
    expect(parseLyricTtml(xml).lines[0]).toMatchObject({ beginMs: 1000, endMs: 2000 });
  });

  it('rejects unknown inline structure instead of silently flattening it', () => {
    expect(() => parseLyricTtml('<tt xmlns="http://www.w3.org/ns/ttml"><body><p><x-translation>translation</x-translation></p></body></tt>')).toThrow('ttml.elementUnsupported');
  });

  it('reads the reference tool 注音, translation, romanization and background sample', () => {
    const source = readFileSync('../tests/fixtures/ttml/reference-rich.ttml', 'utf8');
    const document = parseLyricTtml(source);
    expect(document.lines).toHaveLength(2);
    expect(lineText(document.lines[0])).toBe('今日も歌う');
    expect(document.lines[0].words[0].rubyUnits.map((unit) => [unit.reading, unit.beginMs, unit.endMs])).toEqual([
      ['きょ', 0, 500], ['う', 500, 1000],
    ]);
    const state = createLyricEditorState(document);
    expect(() => executeLyricCommand(state, { type: 'set-word-time', lineId: document.lines[0].id, wordId: document.lines[0].words[0].id, beginMs: 600, endMs: 1000 })).toThrow('command.rubyOutsideWord');
    expect(document.translationTracks.flatMap(track => track.contents.filter(content => content.lineId === document.lines[0].id).map(({ lineId: _lineId, ...content }) => ({ ...content, language: track.language, purpose: track.purpose })))).toEqual([{ id: expect.any(String), purpose: 'subtitle' as const, kind: 'plain' as const,  language: 'zh', text: '今天也唱歌' }]);
    expect(document.romanizationTracks[0]).toMatchObject({ language: 'ja-Latn', contents: [{ lineId: document.lines[0].id, kind: 'plain', text: 'kyou mo utau' }] });
    expect(document.lines[1]).toMatchObject({ backgroundOf: document.lines[0].id, beginMs: 500, endMs: 1800 });
    expect(lineText(document.lines[1])).toBe('響く');
    const reopened = parseLyricTtml(serializeLyricTtml(document, { draft: true }));
    expect(reopened.lines.map(lineText)).toEqual(['今日も歌う', '響く']);
    expect(reopened.lines[0].words[0].rubyUnits).toEqual(document.lines[0].words[0].rubyUnits);
  });

  it('roundtrips timed per-word romanization from the reference tool', () => {
    const source = readFileSync('../tests/fixtures/ttml/reference-word-roman.ttml', 'utf8');
    const document = parseLyricTtml(source);
    expect(document.romanizationTracks[0].contents[0]).toMatchObject({ kind: 'timed', units: [{ text: 'kyou' }, { text: 'sora' }] });
    expect(document.lines[0].words[0].rubyUnits.map((unit) => unit.reading)).toEqual(['きょ', 'う']);
    for (const draft of [true, false]) {
      const output = serializeLyricTtml(document, { draft });
      expect(output).toContain(`<iTunesMetadata xmlns="http://music.apple.com/lyric-ttml-internal">`);
      expect(output).toContain('itunes:key="L1"');
      const reopened = parseLyricTtml(output);
      expect(reopened.romanizationTracks[0].contents[0]).toMatchObject({ kind: 'timed', units: [{ text: 'kyou' }, { text: 'sora' }] });
    }
  });

  it('keeps untimed track units in drafts and requires timing for exchange', () => {
    const document = createLyricDocument('今日');
    document.romanizationTracks.push({ id: 'track', language: null, contents: [{ id: 'content', lineId: document.lines[0].id, kind: 'timed', units: [{ id: 'unit', text: 'kyou', beginMs: null, endMs: null }] }] });
    expect(parseLyricTtml(serializeLyricTtml(document, { draft: true })).romanizationTracks).toEqual(document.romanizationTracks);
    expect(() => serializeLyricTtml(document)).toThrow('ttml.unitNeedsTime');
  });

  it.each(['amll', 'apple'])('roundtrips reference %s metadata, song part and background timing', (style) => {
    const source = readFileSync(`../tests/fixtures/ttml/reference-${style}-metadata.ttml`, 'utf8');
    const document = parseLyricTtml(source);
    expect(document.metadata).toMatchObject({ title: ['自作サンプル'], artist: ['Test'], songwriter: ['Composer'] });
    expect(document.lines.map(lineText)).toEqual(['今日 も歌う', '響く', '宇宙']);
    expect(document.lines[0].songPart).toBe('Verse');
    expect(document.lines[2]).toMatchObject({ agentRefs: ['v2'] });
    expect(document.translationTracks.flatMap(track => track.contents.filter(content => content.lineId === document.lines[0].id).map(({ lineId: _lineId, ...content }) => ({ ...content, language: track.language, purpose: track.purpose })))).toEqual([{ id: expect.any(String), purpose: 'subtitle' as const, kind: 'plain' as const,  language: 'zh', text: '今天 也唱歌' }]);
    expect(document.romanizationTracks[0]).toMatchObject({ language: 'ja-Latn', contents: [{ lineId: document.lines[0].id, kind: 'plain', text: 'kyou mo utau' }] });
    expect(document.lines[1]).toMatchObject({ backgroundOf: 'L1', beginMs: 1500, endMs: 2700 });
    const state = createLyricEditorState(document);
    const edited = executeLyricCommand(state, { type: 'edit-word', lineId: 'L1', wordId: document.lines[0].words[1].id, text: ' も唄う' });
    const undone = undoLyricCommand(edited);
    expect(lineText(undone.present.lines[0])).toBe('今日 も歌う');
    const reopened = parseLyricTtml(serializeLyricTtml(undone.present, { draft: true }));
    expect(reopened.lines).toEqual(undone.present.lines);
    expect(reopened.metadata).toEqual(undone.present.metadata);
    const singerChanged = executeLyricCommand(state, { type: 'set-line-agents', lineId: 'L2', agentRefs: ['v1'] });
    expect(parseLyricTtml(serializeLyricTtml(singerChanged.present)).lines[2]).toMatchObject({ agentRefs: ['v1'] });
  });

  it('creates background vocals and metadata in one semantic document', () => {
    const document = createLyricDocument('今日');
    const parentLineId = document.lines[0].id;
    let state = createLyricEditorState(document);
    state = executeLyricCommand(state, { type: 'batch', commands: [
      { type: 'insert-line', afterLineId: parentLineId, line: createLine('響く', 'background') },
      { type: 'set-background-of', lineId: 'background', parentLineId },
      { type: 'set-metadata', key: 'title', values: ['自作サンプル'] },
    ] });
    const reopened = parseLyricTtml(serializeLyricTtml(state.present, { draft: true }));
    expect(reopened.lines.map(lineText)).toEqual(['今日', '響く']);
    expect(reopened.lines[1].backgroundOf).toBe(parentLineId);
    expect(reopened.metadata.title).toEqual(['自作サンプル']);
    expect(undoLyricCommand(state).present).toBe(document);
  });

});

it.each(['draft', 'exchange'] as const)('%s roundtrip preserves independent background and extends only body duration', mode => {
  const document = parseLyricTtml('<tt xmlns="http://www.w3.org/ns/ttml"><body><div><p xml:id="parent" begin="1" end="2"><span begin="1" end="2">主行</span></p><p xml:id="background" begin="2" end="5"><span begin="2" end="4">背景</span></p></div></body></tt>');
  const attached = executeLyricCommand(createLyricEditorState(document), { type: 'set-background-of', lineId: 'background', parentLineId: 'parent' }).present;
  const xml = serializeLyricTtml(attached, { draft: mode === 'draft' });
  const tree = new DOMParser().parseFromString(xml, 'application/xml');
  expect(tree.getElementsByTagName('body')[0].getAttribute('dur')).toBe('00:05.000');
  const reopened = parseLyricTtml(xml);
  if (mode === 'draft') expect(reopened.lines[1].id).toBe('background');
  expect(reopened.lines[0]).toMatchObject({ beginMs: 1000, endMs: 2000 });
  expect(reopened.lines[1]).toMatchObject({ backgroundOf: reopened.lines[0].id, beginMs: 2000, endMs: 5000, words: [{ beginMs: 2000, endMs: 4000 }] });
});


it('round-trips standalone background lines in Halcyon format with metadata, unwrapped translations, and multi-x-bg splitting', () => {
  const doc = createLyricDocument();
  doc.agents = [{ id: 'v1', name: null, type: 'person' }];
  doc.lines = [
    {
      id: 'L1',
      words: [{ id: 'w1', text: 'ah & oh', beginMs: 1000, endMs: 4000, rubyUnits: [], obscene: false }],
      beginMs: 1000,
      endMs: 4000,
      agentRefs: ['v1'],
      backgroundOf: null,
      isBackground: true,
      songPart: 'Chorus',
    },
    { ...createLine('main', 'L2'), beginMs: 5000, endMs: 7000, agentRefs: ['v1'], songPart: 'Chorus' },
  ];
  doc.translationTracks = [{ id: 't1', language: 'zh-Hans', purpose: 'subtitle', contents: [{ id: 'tc1', lineId: 'L1', kind: 'plain', text: '翻译' }] }];
  doc.romanizationTracks = [{ id: 'r1', language: 'ja-Latn', contents: [{ id: 'rc1', lineId: 'L1', kind: 'plain', text: 'a o' }] }];

  const published = serializeLyricTtml(doc);
  expect(published).toContain('<p xml:id="L1" itunes:key="L1" begin="00:01.000" end="00:04.000" ttm:agent="v1"><span ttm:role="x-bg" xml:id="L1-bg" begin="00:01.000" end="00:04.000"><span begin="00:01.000" end="00:04.000">(ah &amp; oh)</span></span></p>');
  expect(published).toContain('<text for="L1"><span ttm:role="x-bg" for="L1-bg">(翻译)</span></text>');
  expect(published).toContain('<text for="L1"><span ttm:role="x-bg" for="L1-bg">(a o)</span></text>');

  const parsed = parseLyricTtml(published);
  expect(parsed.lines[0]).toMatchObject({ id: 'L1', isBackground: true, backgroundOf: null, songPart: 'Chorus', agentRefs: ['v1'], beginMs: 1000, endMs: 4000 });
  expect(parsed.lines[0].words.map(w => w.text).join('')).toBe('ah & oh');
  expect(parsed.translationTracks[0].contents[0]).toMatchObject({ lineId: 'L1', kind: 'plain', text: '翻译' });
  expect(parsed.romanizationTracks[0].contents[0]).toMatchObject({ lineId: 'L1', kind: 'plain', text: 'a o' });

  const draft = serializeLyricTtml(doc, { draft: true });
  const draftParsed = parseLyricTtml(draft, { draft: true });
  expect(draftParsed.lines[0]).toMatchObject({ id: 'L1', isBackground: true, backgroundOf: null, songPart: 'Chorus', agentRefs: ['v1'] });

  const external = `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" itunes:timing="word">
    <head><metadata><ttm:agent xml:id="v1" type="person"/>
      <itunes:iTunesMetadata>
        <itunes:translations><itunes:translation type="subtitle" xml:lang="zh-Hans"><itunes:text for="L1">直接翻译</itunes:text></itunes:translation></itunes:translations>
      </itunes:iTunesMetadata>
    </metadata></head>
    <body><div itunes:songPart="Intro">
      <p xml:id="L1" begin="00:01.000" end="00:04.000" ttm:agent="v1"><span ttm:role="x-bg"><span begin="00:01.000" end="00:04.000">(hey)</span></span></p>
      <p xml:id="L2" begin="00:05.000" end="00:09.000" ttm:agent="v1">
        <span ttm:role="x-bg" xml:id="L2-a" begin="00:05.000" end="00:07.000"><span begin="00:05.000" end="00:07.000">(one)</span></span>
        <span ttm:role="x-bg" xml:id="L2-b" begin="00:07.000" end="00:09.000"><span begin="00:07.000" end="00:09.000">(two)</span></span>
      </p>
    </div></body></tt>`;
  const extParsed = parseLyricTtml(external);
  expect(extParsed.lines).toHaveLength(3);
  expect(extParsed.lines[0]).toMatchObject({ id: 'L1', isBackground: true, backgroundOf: null, songPart: 'Intro', agentRefs: ['v1'], beginMs: 1000, endMs: 4000 });
  expect(extParsed.lines[1]).toMatchObject({ id: 'L2-a', isBackground: true, backgroundOf: null, songPart: 'Intro', agentRefs: ['v1'], beginMs: 5000, endMs: 7000 });
  expect(extParsed.lines[2]).toMatchObject({ id: 'L2-b', isBackground: true, backgroundOf: null, songPart: 'Intro', agentRefs: ['v1'], beginMs: 7000, endMs: 9000 });
  expect(extParsed.translationTracks[0].contents[0]).toMatchObject({ lineId: 'L1', kind: 'plain', text: '直接翻译' });

  const colliding = createLyricDocument();
  colliding.lines = [
    { id: 'L1', words: [{ id: 'w1', text: 'first', beginMs: 1000, endMs: 2000, rubyUnits: [], obscene: false }], beginMs: 1000, endMs: 2000, agentRefs: [], backgroundOf: null, isBackground: true, songPart: null },
    { id: 'L1-bg', words: [{ id: 'w2', text: 'second', beginMs: 3000, endMs: 4000, rubyUnits: [], obscene: false }], beginMs: 3000, endMs: 4000, agentRefs: [], backgroundOf: null, isBackground: true, songPart: null },
  ];
  colliding.translationTracks = [{ id: 't1', language: 'zh-Hans', purpose: 'subtitle', contents: [{ id: 'tc1', lineId: 'L1', kind: 'plain', text: '译1' }] }];
  const collidingXml = serializeLyricTtml(colliding);
  expect(collidingXml).toContain('<span ttm:role="x-bg" xml:id="L1-bg-2"');
  expect(collidingXml).toContain('<text for="L1"><span ttm:role="x-bg" for="L1-bg-2">(译1)</span></text>');
  expect(parseLyricTtml(collidingXml).translationTracks[0].contents[0]).toMatchObject({ lineId: 'L1', text: '译1' });
});
