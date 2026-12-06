import { expect, it } from 'vitest';
import { createProjectDocument } from '../../frontend/src/domain/project-document';
import { createLine, createWord } from '../../frontend/src/domain/lyric-document';
import { parseLyricTtml, serializeLyricTtml } from '../../frontend/src/adapters/ttml/lyric-codec';
import { createToolRegistry } from '../src/mcp-server';
import type { McpToolPayload } from '../src/tools/registry';
import { projectFixture } from './project-fixture';
it('projects stable sublyric IDs and emits independently parseable TTML dependency closure', async () => {
  const doc = createProjectDocument();
  doc.lyrics.agents = [{ id: 'v', name: 'voice', type: 'character', actorRef: 'a' }, { id: 'a', name: 'actor', type: 'person' }];
  doc.lyrics.lines = [{ ...createLine(' main ', 'l'), agentRefs: ['v'], endMs: 200 }, { ...createLine(' background ', 'b'), backgroundOf: 'l' }, { ...createLine('next', 'n'), beginMs: 200 }];
  doc.lyrics.translationTracks = [{ id: 't', language: 'zh', purpose: 'subtitle', contents: [{ id: 'c', lineId: 'b', kind: 'timed', units: [{ id: 'u', text: ' translation ', beginMs: null, endMs: null }] }] }];
  doc.lyrics.romanizationTracks = [{ id: 'r', language: 'ja-Latn', contents: [{ id: 'rc', lineId: 'b', kind: 'timed', units: [{ id: 'ru', text: ' roman ', beginMs: null, endMs: null }] }] }];
  const f = projectFixture(doc), registry = createToolRegistry();
  const json = await registry.call('get_lyrics', { project_id: 'p', line_ids: ['b'] }, f) as { lines: Record<string, unknown>[] };
  expect(json.lines[0]).toMatchObject({ translations: [{ content_id: 'c', kind: 'timed', units: [{ unit_id: 'u' }] }], romanizations: [{ content_id: 'rc', units: [{ unit_id: 'ru' }] }] });
  const result = await registry.call('get_lyrics', { project_id: 'p', line_ids: ['b'], start_line: 99, format: 'editable_ttml' }, f) as McpToolPayload;
  expect(JSON.parse((result.content[0] as { text: string }).text)).toMatchObject({ partial: true, roundtrip_safe: false, context_only_line_ids: ['l'], sidecar: { editing: { syncStops: {}, emptyBeats: {} } } });
  expect(JSON.parse((result.content[0] as { text: string }).text).range).toEqual({ line_ids: ['b'] });
  const xml = (result.content[1] as { text: string }).text;
  expect(xml).toContain('studio:null'); expect(xml).toContain('studio:id');
  const parsed = parseLyricTtml(xml);
  expect(parsed.lines.map(line => line.id)).toEqual(['l', 'b']);
  expect(parsed.agents.map(agent => agent.id)).toEqual(['v', 'a']);
  expect(parsed.lines[1].words.map(word => word.text).join('')).toBe(' background ');
});
it('uses the formal TTML exporter for complete exchange views', async () => {
  const doc = createProjectDocument(); doc.lyrics.lines = [{ ...createLine('', 'l'), beginMs: 100, endMs: 500, words: [{ ...createWord('word', 'w'), beginMs: 100, endMs: 500 }] }];
  const f = projectFixture(doc), registry = createToolRegistry();
  const result = await registry.call('get_lyrics', { project_id: 'p', format: 'exchange_ttml' }, f) as McpToolPayload;
  expect((result.content[1] as { text: string }).text).toBe(serializeLyricTtml(f.doc().lyrics, { editing: doc.editing }));
});

it.each(['editable_ttml', 'exchange_ttml'])('exports all 240 lines by default in %s and honors explicit selectors', async format => {
  const doc = createProjectDocument();
  doc.lyrics.lines = Array.from({ length: 240 }, (_, i) => ({ ...createLine('', `l${i}`), beginMs: i*1000, endMs: i*1000+500,
    words: [{ ...createWord(`line${i}`, `w${i}`), beginMs: i*1000, endMs: i*1000+500 }] }));
  const f = projectFixture(doc), registry = createToolRegistry();
  const read = async (selectors = {}) => {
    const result = await registry.call('get_lyrics', { project_id: 'p', format, ...selectors }, f) as McpToolPayload;
    return { meta: JSON.parse((result.content[0] as { text: string }).text), lyrics: parseLyricTtml((result.content[1] as { text: string }).text) };
  };
  const full = await read(); expect(full.meta).toMatchObject({ total_lines: 240, returned_lines: 240, partial: false });
  expect(full.lyrics.lines).toHaveLength(240);
  const page = await read({ start_line: 51, limit: 20 });
  expect(page.meta).toMatchObject({ total_lines: 240, returned_lines: 20, partial: true }); expect(page.lyrics.lines).toHaveLength(20);
  expect((await read({ start_line: 1 })).meta.returned_lines).toBe(50);
  expect((await read({ limit: 5 })).meta.returned_lines).toBe(5);
  expect((await read({ line_ids: ['l239'] })).meta.returned_lines).toBe(1);
  expect(await registry.call('get_lyrics', { project_id: 'p' }, f)).toMatchObject({ total_lines: 240, has_more: true, lines: expect.any(Array) });
  expect(f.writes()).toBe(0);
});
