import {expect,it} from 'vitest';
import {createProjectDocument} from '../../frontend/src/domain/project-document';
import {createToolRegistry} from '../src/mcp-server';
import {projectFixture} from './project-fixture';

it('edits and reads the independent backing slot with CAS while preserving lead segments',async()=>{
 const doc=createProjectDocument();doc.acoustics={analysisId:'lead',segments:[{id:'lead-segment',beginMs:0,endMs:100}],backingAnalysisId:null,backingSegments:[]};
 const fixture=projectFixture(doc,()=>Response.json({asset:{id:'a',duration_ms:2000}}),'a');
 const registry=createToolRegistry();
 await registry.call('edit_acoustics',{project_id:'p',expected_revision:'r1',backing_analysis_id:'backing',backing_segments:[{id:'bg',begin_ms:200,end_ms:700}]},fixture);
 expect(fixture.doc().acoustics.segments).toEqual(doc.acoustics.segments);
 expect(await registry.call('get_acoustics',{project_id:'p',track:'backing'},fixture)).toMatchObject({analysis_id:'backing',backing_analysis_id:'backing',segments:[{segment_id:'bg',begin_ms:200,end_ms:700}]});
 await expect(registry.call('edit_acoustics',{project_id:'p',expected_revision:'r1',track:'backing',operations:[{op:'delete_segment',segment_id:'bg'}]},fixture)).rejects.toMatchObject({status:412});
 expect(fixture.writes()).toBe(1);
});

it('passes backing configuration to separation and rejects invalid center weights',async()=>{
 let request:Record<string,unknown>={};
 const fixture=projectFixture(createProjectDocument(),(url,init)=>{
  if(url.pathname.endsWith('/jobs/vocal')){request=JSON.parse(String(init?.body)).params;return Response.json({id:'j',kind:'vocal',status:'queued',request:{}});}
  return Response.json({asset:{id:'a'}});
 }),registry=createToolRegistry();
 await registry.call('start_vocal_separation',{project_id:'p',extract_backing:true,backing_mid_weight:2.3},fixture);
 expect(request).toMatchObject({extract_backing:true,backing_lead_model:'bs-karaoke',backing_vocal_model:'demucs',backing_mid_weight:2.3,backing_stft_mid:true});
 await registry.call('start_vocal_separation',{project_id:'p',extract_backing:true,backing_stft_mid:false},fixture);
 expect(request).toMatchObject({backing_stft_mid:false,force_separation:false});
 await expect(registry.call('start_vocal_separation',{project_id:'p',extract_backing:true,backing_mid_weight:3.1},fixture)).rejects.toBeDefined();
});

it('forwards explicit backing selection to both alignment preview and launch',async()=>{
 const calls:{url:URL;body?:Record<string,unknown>}[]=[];
 const fixture=projectFixture(createProjectDocument(),(url,init)=>{
  calls.push({url,body:init?.body?JSON.parse(String(init.body)):undefined});
  return Response.json(url.pathname.endsWith('/jobs')?{items:[]}:url.pathname.endsWith('/alignment-preview')?{model_preview:'token',emitting_count:2}:{id:'j',project_id:'p',kind:'alignment',status:'queued'});
 }),registry=createToolRegistry();
 await registry.call('preview_alignment',{project_id:'p',model_id:'m',vocal_result_id:'bg'},fixture);
 expect(calls.at(-1)?.url.searchParams.get('vocal_result_id')).toBe('bg');
 await registry.call('start_alignment',{project_id:'p',model_id:'m',vocal_result_id:'bg'},fixture);
 expect(calls.at(-1)?.body).toMatchObject({params:{audio_source:'vocals',vocal_result_id:'bg'}});
 await expect(registry.call('start_alignment',{project_id:'p',model_id:'m',vocal_result_id:'bg',audio_source:'original'},fixture)).rejects.toMatchObject({status:422});
});
