import { expect, it } from 'vitest';
import { StudioClient } from '../src/client';
import { createToolRegistry } from '../src/mcp-server';
import { createProjectDocument } from '../../frontend/src/domain/project-document';
import { projectFixture } from './project-fixture';

const candidate = (id: string, title: string, source = 'amll', artist = '歌手', album = '专辑') =>
  ({ id, source, title, artists: [artist], album, duration_ms: 1000 });

it('uses title-only AMLL variants, deduplicates and ranks before paging', async () => {
  const seen: {source: string; query: string}[] = [];
  const client = new StudioClient({ baseUrl: 'http://localhost:15173', fetchImpl: async (_url, init) => {
    const body = JSON.parse(String(init?.body)); seen.push(body);
    return Response.json({ items: [candidate('wrong', '无关条目'), candidate('album', '歌', 'amll', '歌手', '其他'), candidate('best', '歌')] });
  } });
  const registry = createToolRegistry(), args = { title: '歌 (Live)', artist: '歌手', album: '专辑', source: 'amll' };
  const page = await registry.call('search_online_lyrics', { ...args, offset: 1, limit: 1 }, { client });
  expect(page).toMatchObject({ total: 3, offset: 1, limit: 1, has_more: true,
    source_counts: { amll: 3, netease: 0, qqmusic: 0, kugou: 0 }, items: [{ id: 'album' }] });
  expect(seen.length).toBeGreaterThan(1);
  expect(seen.every(item => item.source === 'amll' && !item.query.includes('歌手'))).toBe(true);
  expect(seen.some(item => item.query === '歌')).toBe(true);
  expect(await registry.call('search_online_lyrics', { ...args, offset: 3 }, { client })).toMatchObject({ items: [], total: 3, has_more: false });
});

it('keeps source-local IDs separate, reports failed sources and validates pagination', async () => {
  const client = new StudioClient({ baseUrl: 'http://localhost:15173', fetchImpl: async (_url, init) => {
    const { source } = JSON.parse(String(init?.body));
    if (source === 'kugou') return Response.json({ code: 'offline', message: 'offline', retryable: true }, { status: 502 });
    return Response.json({ items: [candidate('same', '歌', source)] });
  } });
  const registry = createToolRegistry();
  expect(await registry.call('search_online_lyrics', { query: '歌', limit: 2 }, { client })).toMatchObject({
    total: 3, has_more: true, source_counts: { amll: 1, netease: 1, qqmusic: 1, kugou: 0 }, source_errors: { kugou: expect.stringContaining('offline') },
  });
  await expect(registry.call('search_online_lyrics', { query: '歌', source: 'kugou' }, { client })).rejects.toMatchObject({ status: 502 });
  for (const args of [{}, { title: ' ' }, { query: '歌', limit: 51 }, { query: '歌', offset: -1 }, { query: '歌', offset: 0.5 }]) {
    await expect(registry.call('search_online_lyrics', args, { client })).rejects.toBeDefined();
  }
});

it('keeps partial variant successes and reports their provider error', async () => {
  const client = new StudioClient({ baseUrl: 'http://localhost:15173', fetchImpl: async (_url, init) => {
    const { query } = JSON.parse(String(init?.body));
    return query.includes('歌手') ? Response.json({ code: 'offline', message: 'offline', retryable: true }, { status: 502 })
      : Response.json({ items: [candidate('found', '歌', 'netease')] });
  } });
  expect(await createToolRegistry().call('search_online_lyrics', { title: '歌', artist: '歌手', source: 'netease' }, { client })).toMatchObject({
    total: 1, items: [{ id: 'found' }], source_errors: { netease: expect.stringContaining('offline') },
  });
});

it.each(['krc', 'lys'] as const)('fetches and imports %s with original timing and side tracks', async format => {
  const language = Buffer.from(JSON.stringify({ content: [
    { type: 1, lyricContent: [['译文']] }, { type: 0, lyricContent: [['ko', 'e']] },
  ] })).toString('base64');
  const content = format === 'krc' ? `[language:${language}]\n[1000,1000]<0,500,0>声<500,500,0>よ` : '[0]声(1000,500)よ(1500,500)';
  const payload = { empty: false, format, content, metadata: { kugouMusicId: ['hash'] } };
  const f = projectFixture(createProjectDocument(), () => Response.json(payload)), registry = createToolRegistry();
  const result = await registry.call('fetch_online_lyrics', { candidate: candidate('hash', '歌', 'kugou') }, f) as { content: string; metadata: Record<string,string[]>; capabilities: string[] };
  expect(result).toMatchObject({ empty: false, format, has_embedded_sublyrics: format === 'krc', line_count: 1, preview: [{ text: '声よ', begin_ms: 1000, end_ms: 2000 }] });
  expect(result.capabilities).toContain('capability.wordTimed');
  if (format === 'krc') {
    expect(result.capabilities).toEqual(expect.arrayContaining(['capability.translation','capability.romanization']));
    expect(result).not.toHaveProperty('translation'); expect(result).not.toHaveProperty('romanization');
  }
  await registry.call('import_lyrics', { project_id: 'p', content: result.content, format, incoming_metadata: result.metadata, mode: 'replace_if_empty' }, f);
  const saved = f.doc().lyrics;
  expect(saved.lines[0].words.map(word => [word.text,word.beginMs,word.endMs])).toEqual([['声',1000,1500],['よ',1500,2000]]);
  expect(saved.metadata.kugouMusicId).toEqual(['hash']);
  expect(saved.translationTracks).toHaveLength(format === 'krc' ? 1 : 0);
  expect(saved.romanizationTracks).toHaveLength(format === 'krc' ? 1 : 0);
});
