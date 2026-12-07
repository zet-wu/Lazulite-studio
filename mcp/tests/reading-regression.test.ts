import { expect, it } from 'vitest';
import { createProjectDocument } from '../../frontend/src/domain/project-document';
import { createLine, createWord } from '../../frontend/src/domain/lyric-document';
import { createToolRegistry } from '../src/mcp-server';
import { formatToolError } from '../src/tools/registry';
import { projectFixture } from './project-fixture';

it.each([true, false])('atomically reannotates ruby words with inherited timing=%s, beats and singers', async timed => {
  const doc = createProjectDocument();
  const word = { ...createWord('待っ', 'w'), agentRefs: ['v'], rubyUnits: [{ id: 'old', reading: 'まっ', beginMs: timed ? 100 : null, endMs: timed ? 900 : null }] };
  doc.lyrics.agents = [{ id: 'v', type: 'person', name: null }]; doc.amll.noWordAgents = false;
  doc.lyrics.lines = [{ ...createLine('', 'l'), beginMs: timed ? 100 : null, endMs: timed ? 900 : null, words: [word] }, { ...createLine('', 'next'), beginMs: 900 }];
  doc.editing.emptyBeats = { old: { kind: 'ruby', count: 2 } };
  const fixture = projectFixture(doc), registry = createToolRegistry();
  const result = await registry.call('apply_readings', { project_id: 'p', expected_revision: 'r1', overwrite_existing: true, operations: [{ mode: 'split_and_set_word', line_id: 'l', word_id: 'w', parts: [{ text: '待', readings: ['ま'] }, { text: 'っ', readings: [] }] }] }, fixture) as { created_word_ids: string[] };
  expect(result.created_word_ids).toHaveLength(1); expect(fixture.writes()).toBe(1);
  const saved = fixture.doc(), words = saved.lyrics.lines[0].words;
  expect(words.map(word => word.text)).toEqual(['待', 'っ']);
  expect(words[0].rubyUnits[0]).toMatchObject({ reading: 'ま', beginMs: timed ? 100 : null, endMs: timed ? 500 : null });
  expect(words[1]).toMatchObject({ beginMs: timed ? 500 : null, endMs: timed ? 900 : null, agentRefs: ['v'] });
  expect(saved.editing.emptyBeats).toEqual({ [words[0].rubyUnits[0].id]: { kind: 'ruby', count: 2 } });
});
it('splits old ruby through line spans and reports exact failed operation without saving', async () => {
  const doc = createProjectDocument(); doc.lyrics.lines = [{ ...createLine('', 'l'), words: [{ ...createWord('真彷徨しゃっ', 'w'), rubyUnits: [{ id: 'r', reading: 'しんさまようしゃっ', beginMs: null, endMs: null }] }] }];
  const f = projectFixture(doc), registry = createToolRegistry();
  await registry.call('apply_readings', { project_id: 'p', overwrite_existing: true, operations: [{ mode: 'set_line_spans', line_id: 'l', spans: [{ base_start: 0, base_end: 1, readings: ['し', 'ん'] }, { base_start: 1, base_end: 3, readings: ['さ', 'ま', 'よ', 'う'] }] }] }, f);
  expect(f.doc().lyrics.lines[0].words.map(word => word.text)).toEqual(['真', '彷徨', 'しゃっ']);
  const revision = f.revision();
  try { await registry.call('apply_readings', { project_id: 'p', overwrite_existing: true, operations: [{ mode: 'set_word', line_id: 'l', word_id: 'w', readings: ['ま'] }, { mode: 'split_and_set_word', line_id: 'l', word_id: 'w', parts: [{ text: 'あ', readings: [] }, { text: 'い', readings: [] }] }] }, f); expect.unreachable(); }
  catch (error) {
    const formatted = formatToolError(error);
    expect(formatted).toMatchObject({ code: 'split_text_mismatch', details: { operation_index: 1, mode: 'split_and_set_word', line_id: 'l', word_id: 'w', current_revision: revision } });
    expect(formatted.details).not.toHaveProperty('parts');
  }
  expect(f.revision()).toBe(revision); expect(f.writes()).toBe(1);
});

it('splits a kana phrase while preserving a partially timed envelope', async () => {
  const doc = createProjectDocument(); doc.lyrics.lines = [{ ...createLine('', 'l'), words: [{ ...createWord('しゃっティ', 'w'), beginMs: 100, rubyUnits: [{ id: 'r', reading: 'しゃっティ', beginMs: 100, endMs: null }] }] }];
  const f = projectFixture(doc);
  await createToolRegistry().call('apply_readings', { project_id: 'p', overwrite_existing: true, operations: [{ mode: 'split_and_set_word', line_id: 'l', word_id: 'w', parts: ['しゃ','っ','ティ'].map(text => ({ text, readings: [] })) }] }, f);
  expect(f.doc().lyrics.lines[0].words.map(w => [w.text,w.beginMs,w.endMs])).toEqual([['しゃ',100,100],['っ',100,100],['ティ',100,100]]);
});

it('projects Japanese kana anchors with desktop word boundaries and applies the resulting kanji spans', async () => {
  const doc = createProjectDocument();
  doc.lyrics.lines = [{ ...createLine('伸ばし色褪せ', 'l') }, { ...createLine('', 'compound'), words: [createWord('今','w1'),createWord('日','w2')] }];
  const f = projectFixture(doc, () => Response.json({ ranges: [
    { line_id: 'l', base_start: 0, base_end: 3, base: '伸ばし', reading: 'のばし' },
    { line_id: 'l', base_start: 3, base_end: 6, base: '色褪せ', reading: 'いろあせ' },
    { line_id: 'compound', base_start: 0, base_end: 2, base: '今日', reading: 'きょう' },
  ] })), registry = createToolRegistry();
  const result = await registry.call('analyze_japanese_reading', { project_id: 'p' }, f) as { lines: { ranges: { base_start: number; base_end: number; base: string; reading: string }[] }[] };
  expect(result.lines[0].ranges).toEqual([
    { base_start: 0, base_end: 1, base: '伸', reading: 'の' },
    { base_start: 3, base_end: 5, base: '色褪', reading: 'いろあ' },
  ]);
  expect(result.lines[1].ranges).toEqual([{ base_start: 0, base_end: 2, base: '今日', reading: 'きょう', crosses_word_boundary: true }]); expect(f.writes()).toBe(0);
  const merged = await registry.call('analyze_japanese_reading', { project_id: 'p', auto_merge: true }, f) as typeof result;
  expect(merged.lines[1].ranges).toEqual(result.lines[1].ranges);
  await registry.call('apply_readings', { project_id: 'p', operations: [{ mode: 'set_line_spans', line_id: 'l', spans: result.lines[0].ranges.map(range => ({ base_start: range.base_start, base_end: range.base_end, readings: [range.reading] })) }] }, f);
  expect(f.doc().lyrics.lines[0].words.map(word => word.text)).toEqual(['伸','ばし','色褪','せ']);
});

it.each([
  { text: '伸ばし', existing: null, analyzed: 'のばし', expected: [{ base_start: 0, base_end: 1, base: '伸', reading: 'の' }] },
  { text: '伸ばし', existing: 'のばし', analyzed: 'のばし', expected: [{ base_start: 0, base_end: 1, base: '伸', reading: 'の' }] },
  { text: '今日', existing: 'あした', analyzed: 'きょう', expected: [{ base_start: 0, base_end: 2, base: '今日', reading: 'きょう' }] },
  { text: '今日', existing: 'あした', analyzed: null, expected: [] },
])('returns analysis suggestions independently of existing ruby: $text / $existing / $analyzed', async ({ text, existing, analyzed, expected }) => {
  const doc = createProjectDocument(), word = createWord(text, 'w');
  if (existing) word.rubyUnits = [{ id: 'r', reading: existing, beginMs: 100, endMs: 500 }];
  doc.lyrics.lines = [{ ...createLine('', 'l'), words: [word] }];
  const f = projectFixture(doc, () => Response.json({ ranges: analyzed ? [
    { line_id: 'l', base_start: 0, base_end: Array.from(text).length, base: text, reading: analyzed },
  ] : [] }));
  const before = f.doc();
  const result = await createToolRegistry().call('analyze_japanese_reading', { project_id: 'p' }, f) as {
    lines: { ranges: unknown[]; words: { ruby: string[] }[] }[];
  };
  expect(result.lines[0].ranges).toEqual(expected);
  expect(result.lines[0].words[0].ruby).toEqual(existing ? [existing] : []);
  expect(f.doc()).toEqual(before); expect(f.revision()).toBe('r1'); expect(f.writes()).toBe(0);
});

it('keeps overwrite consent separate from new analysis of an annotated word', async () => {
  const doc = createProjectDocument();
  doc.lyrics.lines = [{ ...createLine('', 'l'), words: [{ ...createWord('今日', 'w'),
    rubyUnits: [{ id: 'old', reading: 'あした', beginMs: 100, endMs: 500 }] }] }];
  const f = projectFixture(doc, () => Response.json({ ranges: [
    { line_id: 'l', base_start: 0, base_end: 2, base: '今日', reading: 'きょう' },
  ] })), registry = createToolRegistry();
  const analysis = await registry.call('analyze_japanese_reading', { project_id: 'p' }, f) as { lines: { ranges: { reading: string }[] }[] };
  const operations = [{ mode: 'set_word', line_id: 'l', word_id: 'w', readings: [analysis.lines[0].ranges[0].reading] }];
  await expect(registry.call('apply_readings', { project_id: 'p', operations }, f)).rejects.toThrow();
  expect(f.writes()).toBe(0); expect(f.doc().lyrics.lines[0].words[0].rubyUnits[0].reading).toBe('あした');
  await registry.call('apply_readings', { project_id: 'p', overwrite_existing: true, operations }, f);
  expect(f.writes()).toBe(1); expect(f.doc().lyrics.lines[0].words[0].rubyUnits.map(unit => unit.reading)).toEqual(['きょう']);
});


it('retains compound suggestions after single-character segmentation and applies explicit character spans', async () => {
  const doc = createProjectDocument();
  doc.lyrics.lines = [{ ...createLine('', 'l'), words: Array.from('「部屋景色」').map((text, i) => createWord(text, `w${i}`)) }];
  const f = projectFixture(doc, () => Response.json({ ranges: [
    { line_id: 'l', base_start: 1, base_end: 3, base: '部屋', reading: 'へや' },
    { line_id: 'l', base_start: 3, base_end: 5, base: '景色', reading: 'けしき' },
  ] })), registry = createToolRegistry();
  expect(await registry.call('analyze_japanese_reading', { project_id: 'p' }, f)).toMatchObject({ lines: [{ ranges: [
    { base_start: 1, base_end: 3, base: '部屋', reading: 'へや', crosses_word_boundary: true },
    { base_start: 3, base_end: 5, base: '景色', reading: 'けしき', crosses_word_boundary: true },
  ] }] });
  expect(f.writes()).toBe(0);
  await registry.call('apply_readings', { project_id: 'p', operations: [{ mode: 'set_line_spans', line_id: 'l', spans:
    [['へ'], ['や'], ['け'], ['し','き']].map((readings, i) => ({ base_start: i + 1, base_end: i + 2, readings }))
  }] }, f);
  const words = f.doc().lyrics.lines[0].words;
  expect(words.map(word => [word.text, word.rubyUnits.map(unit => unit.reading)])).toEqual([
    ['「', []], ['部', ['へ']], ['屋', ['や']], ['景', ['け']], ['色', ['し','き']], ['」', []],
  ]);
  expect(words[0].beginMs).toBeNull(); expect(words.at(-1)!.endMs).toBeNull();
});
