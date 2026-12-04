import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { expect, it } from 'vitest';
import { createProjectDocument } from '../../frontend/src/domain/project-document';
import { createMcpServer, createToolRegistry } from '../src/mcp-server';
import { projectFixture } from './project-fixture';

it('queries succeeded applied/unapplied jobs with compact defaults and local candidates without writes', async () => {
  const line = { line_id: 'line', expected_romaji: 'hoo', decoded_romaji: 'hoho', low_chars: [] };
  const queryBodies: unknown[] = [];
  const fixture = projectFixture(createProjectDocument(), (url, init) => {
    const path = url.pathname;
    if (path === '/api/v1/jobs/job%20%2F1' || path === '/api/v1/jobs/pending') {
      expect(init?.method ?? 'GET').toBe('GET');
      return Response.json({
        project_id: 'p', kind: 'alignment', status: 'succeeded',
        acknowledged_state: path.endsWith('/pending') ? null : 'applied',
      });
    }
    expect(['/api/v1/jobs/job%20%2F1/phonetics', '/api/v1/jobs/pending/phonetics']).toContain(path);
    expect(init?.method).toBe('POST');
    const body = JSON.parse(String(init?.body));
    queryBodies.push(body);
    const result = { schema_version: 'studio-alignment-phonetics-v1', detail: 'summary', lines: [line] };
    const evidence = { actual_range_ms: [0, 15000], decoded_peaks: [{ char: 'h', time_ms: 120, prob: 0.9 }] };
    if (body.start_ms !== undefined) return Response.json({ ...result, detail: 'full', window: evidence });
    if (body.detail === 'full') {
      const candidates = [{ reading: 'ほほ', total_logp: -10 }, { reading: 'ほお', total_logp: -20 }];
      return Response.json({ ...result, detail: 'full', lines: [{ ...line, ...evidence, candidates }] });
    }
    return Response.json(result);
  });
  const server = createMcpServer(fixture.client);
  const client = new Client({ name: 'phonetics-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    const name = 'inspect_alignment_phonetics';
    const tools = await client.listTools();
    expect(tools.tools.find(tool => tool.name === name)?.annotations)
      .toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true });
    const inspect = async (args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: { project_id: 'p', ...args } });
      expect(result.isError).toBeFalsy();
      const [content] = result.content as Array<{ type: string; text: string }>;
      expect(content.type).toBe('text');
      return JSON.parse(content.text);
    };

    expect(await inspect({ job_id: 'job /1' })).toMatchObject({ detail: 'summary', lines: [line] });
    expect(queryBodies.at(-1)).toEqual({ detail: 'summary', padding_ms: 200, low_confidence_threshold: 0.05 });
    const candidates = [{ label: 'live', reading: 'ほほ' }, { reading: 'ほお' }];
    expect(await inspect({ job_id: 'pending', detail: 'full', line_ids: ['line'], candidates }))
      .toMatchObject({ detail: 'full', lines: [{ candidates: [{ total_logp: -10 }, { total_logp: -20 }] }] });
    expect(queryBodies.at(-1)).toMatchObject({ detail: 'full', line_ids: ['line'], candidates });
    expect(await inspect({ job_id: 'pending', start_ms: 0, end_ms: 15000 }))
      .toMatchObject({ detail: 'full', window: { decoded_peaks: [{ char: 'h', time_ms: 120 }] } });
    expect(queryBodies.at(-1)).toMatchObject({ start_ms: 0, end_ms: 15000 });
    expect(fixture.writes()).toBe(0);
  } finally {
    await client.close();
    await server.close();
  }
});

it('rejects invalid scopes before HTTP and enforces task project/kind/status binding', async () => {
  let calls = 0;
  const f = projectFixture(createProjectDocument(), () => { calls++; return Response.json({}); });
  const registry = createToolRegistry();
  for (const body of [
    {detail:'full'}, {detail:'full',line_ids:['1','2','3','4','5','6']},
    {start_ms:0}, {start_ms:10,end_ms:10}, {start_ms:0,end_ms:15001},
    {start_ms:0,end_ms:100,line_ids:['line']}, {line_ids:['line','line']},
    {candidates:[{reading:'a'}]}, {line_ids:['line'],candidates:Array(6).fill({reading:'a'})},
  ]) await expect(registry.call('inspect_alignment_phonetics',{project_id:'p',job_id:'j',...body},f)).rejects.toBeDefined();
  expect(calls).toBe(0);
  for (const [job, code] of [
    [{project_id:'other',kind:'alignment',status:'succeeded'},'project_mismatch'],
    [{project_id:'p',kind:'vocal',status:'succeeded'},'invalid_job_kind'],
    [{project_id:'p',kind:'alignment',status:'running'},'result_not_ready'],
  ] as const) {
    const bound = projectFixture(createProjectDocument(), () => Response.json(job));
    await expect(registry.call('inspect_alignment_phonetics',{project_id:'p',job_id:'j'},bound)).rejects.toMatchObject({body:{code}});
  }
});

it('preserves historical-cache HTTP errors', async () => {
  const f = projectFixture(createProjectDocument(), url => Response.json(url.pathname.endsWith('/phonetics')
    ? {code:'phonetics_not_available',message:'Rerun alignment',retryable:false}
    : {project_id:'p',kind:'alignment',status:'succeeded'}, {status:url.pathname.endsWith('/phonetics')?404:200}));
  await expect(createToolRegistry().call('inspect_alignment_phonetics',{project_id:'p',job_id:'j'},f)).rejects.toMatchObject({status:404,body:{code:'phonetics_not_available'}});
});
