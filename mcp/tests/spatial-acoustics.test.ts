import { expect, it } from 'vitest';
import { createProjectDocument } from '../../frontend/src/domain/project-document';
import { createToolRegistry } from '../src/mcp-server';
import { projectFixture } from './project-fixture';

it('binds listening views and numeric spatial evidence to the same current source', async () => {
  const urls: URL[] = [];
  const fixture = projectFixture(createProjectDocument(), url => {
    urls.push(url);
    if (url.pathname === '/api/v1/projects/p') return Response.json({asset:{id:'source',source_duration_ms:10000}});
    if (url.pathname.endsWith('/spatial-acoustics')) return Response.json({left_right_balance:0.85,coherence:0.35});
    return new Response(Buffer.from('sample'), {headers:{'X-Actual-Start-Ms':'1000','X-Actual-End-Ms':'3000'}});
  }, 'source');
  const registry = createToolRegistry();
  const args = {project_id:'p',start_ms:1000,end_ms:3000};
  expect(await registry.call('get_acoustics', {...args,include_spatial:true}, fixture))
    .toMatchObject({spatial:{left_right_balance:.85,coherence:.35}});
  const result = await registry.call('get_audio_excerpt', {...args,source:'original',channel_view:'right'}, fixture) as {
    content: Array<{text?: string;type:string}>;
  };
  expect(JSON.parse(result.content[0].text!)).toMatchObject({channel_view:'right',actual_range_ms:[1000,3000]});
  expect(Object.fromEntries(urls.find(url=>url.pathname.endsWith('/audio-excerpt'))!.searchParams))
    .toEqual({start_ms:'1000',end_ms:'3000',source_asset_id:'source',channel_view:'right'});
  expect(Object.fromEntries(urls.find(url=>url.pathname.endsWith('/spatial-acoustics'))!.searchParams))
    .toEqual({start_ms:'1000',end_ms:'3000',source_asset_id:'source'});
  expect(fixture.writes()).toBe(0);
});
