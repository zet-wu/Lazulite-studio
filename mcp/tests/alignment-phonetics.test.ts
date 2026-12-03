import { expect, it } from 'vitest';
import { createProjectDocument } from '../../frontend/src/domain/project-document';
import { createToolRegistry } from '../src/mcp-server';
import { projectFixture } from './project-fixture';

it('queries succeeded applied/unapplied jobs with compact defaults and local candidates without writes', async () => {
  const calls: {url: URL; init?: RequestInit}[] = [];
  const f = projectFixture(createProjectDocument(), (url, init) => {
    calls.push({url, init});
    return Response.json(url.pathname.endsWith('/phonetics')
      ? {schema_version:'studio-alignment-phonetics-v1', lines:[{line_id:'line', expected_romaji:'hoo', decoded_romaji:'hoho', low_chars:[]}]}
      : {id:'job /1', project_id:'p', kind:'alignment', status:'succeeded', acknowledged_state:'applied'});
  });
  const registry = createToolRegistry();
  expect(registry.get('inspect_alignment_phonetics')?.annotations).toMatchObject({readOnlyHint:true, destructiveHint:false, idempotentHint:true});
  expect(await registry.call('inspect_alignment_phonetics', {project_id:'p', job_id:'job /1'}, f)).toMatchObject({lines:[{decoded_romaji:'hoho'}]});
  expect(calls.at(-1)!.url.pathname).toBe('/api/v1/jobs/job%20%2F1/phonetics');
  expect(calls.at(-1)!.init?.method).toBe('POST');
  expect(JSON.parse(String(calls.at(-1)!.init?.body))).toEqual({detail:'summary',padding_ms:200,low_confidence_threshold:.05});
  const args = {project_id:'p', job_id:'job /1', detail:'full', line_ids:['line'], candidates:[{label:'live',reading:'ほほ'},{reading:'ほお'}]};
  await registry.call('inspect_alignment_phonetics', args, f);
  expect(JSON.parse(String(calls.at(-1)!.init?.body))).toMatchObject({detail:'full',candidates:args.candidates});
  await registry.call('inspect_alignment_phonetics', {project_id:'p',job_id:'job /1',start_ms:0,end_ms:15000}, f);
  expect(f.writes()).toBe(0);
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
