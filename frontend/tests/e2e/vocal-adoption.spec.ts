import {test,expect} from '@playwright/test';

test('review: delayed job result must not acknowledge only the primary slot',async({page})=>{
 await page.goto('/projects/sample-project/edit');
 await page.getByRole('button',{name:'音频处理',exact:true}).click();
 await page.evaluate(async()=>{
  const browser='/src/mocks/browser.ts',msw='/node_modules/.vite/deps/msw.js';
  const {worker}=await import(browser);const {http,HttpResponse,delay}=await import(msw);
  let job:any=null;
  const base={source_asset_id:'sample-asset',status:'ready',audio_state:'current',duration_ms:120000,model:{model:'fixture'},sample_rate:44100};
  const items=[{...base,id:'cascade',audio_id:'cascade',track_role:'vocal',segments:[{id:'v',beginMs:1000,endMs:2500}]},{...base,id:'cascade-backing',audio_id:'cascade-backing',track_role:'backing',backing_config:{lead_model:'bs-karaoke',vocal_model:'demucs',stft_mid:true,mid_weight:1},segments:[{id:'bg',beginMs:3000,endMs:4000}]}];
  worker.use(
   http.post('/api/v1/projects/:pid/jobs/vocal',async({request}:any)=>{const body=await request.json();job={id:'cascade',kind:'vocal',status:'succeeded',request:body.params};return HttpResponse.json(job,{status:202});}),
   http.get('/api/v1/projects/:pid/jobs',()=>HttpResponse.json({schema_version:'studio-job-list-v1',items:job?[job]:[]})),
   http.get('/api/v1/jobs/cascade/result',async()=>{await delay(2000);return HttpResponse.json({kind:'vocal',analysis_id:'cascade',backing_analysis_id:'cascade-backing'});}),
   http.get('/api/v1/projects/:pid/vocals',()=>HttpResponse.json({items:job?items:[]})),
   http.get('/api/v1/projects/:pid/vocals/:vid/energy',()=>HttpResponse.json({start_ms:0,step_ms:1000,values:[0,.4,.1,0,.3]}))
  );
 });
 await page.getByRole('button',{name:'分离人声',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'分离人声',exact:true});
 await dialog.getByRole('switch',{name:'分离背景',exact:true}).check();
 const detail=page.waitForResponse(r=>r.url().endsWith('/jobs/cascade/result'));
 const ack=page.waitForRequest(r=>r.url().endsWith('/jobs/cascade/acknowledge'));
 await dialog.getByRole('button',{name:'开始分离',exact:true}).click();
 const acknowledge=await ack;
 await detail;
 const snapshot=await page.evaluate(async()=>{const data=await(await fetch('/api/v1/projects/sample-project/document')).json();return data.document.acoustics;});
 console.log('REVIEW OBSERVATION',JSON.stringify({acoustics:snapshot,acknowledged:acknowledge.postDataJSON()}));
 expect(snapshot.analysisId).toBe('cascade');
 expect(snapshot.backingAnalysisId).toBe('cascade-backing');
});

test('review: archived manual backing segments stay editable without a resource binding',async({page})=>{
 await page.addInitScript(()=>{
  const original=window.fetch;
  window.fetch=async(input,init)=>{
   const response=await original(input,init);
   if(String(input).endsWith('/projects/sample-project/document') && (!init?.method || init.method==='GET')){
    const data=await response.json();
    data.document.acoustics={analysisId:null,segments:[{id:'manual-lead',beginMs:1000,endMs:2000}],backingAnalysisId:null,backingSegments:[{id:'manual-backing',beginMs:3000,endMs:4000}]};
    return Response.json(data);
   }
   return response;
  };
 });
 await page.goto('/projects/sample-project/edit');
 await page.getByRole('button',{name:'音频处理',exact:true}).click();
 await expect(page.locator('[data-segment-id="manual-lead"]')).toBeVisible();
 await expect(page.getByRole('combobox',{name:'声学轨道',exact:true})).toHaveCount(0);
 const track=page.getByRole('combobox',{name:'波形／声谱图音源',exact:true});
 console.log('REVIEW ARCHIVE OBSERVATION',JSON.stringify({trackSelectorCount:await track.count(),visibleLead:await page.locator('[data-segment-id="manual-lead"]').count(),visibleBacking:await page.locator('[data-segment-id="manual-backing"]').count()}));
 await expect(track).toBeVisible();
 await track.selectOption('backing');
 await expect(page.locator('[data-segment-id="manual-backing"]')).toBeVisible();
});

for(const lead of [false,true])test(`unbound backing segments support loop, location, save and undo/redo; lead=${lead}`,async({page})=>{
 const energy:string[]=[];page.on('request',request=>{if(/\/vocals\/[^/]+\/energy/.test(request.url()))energy.push(request.url());});
 await page.addInitScript(({lead})=>{
  const original=window.fetch;let initial=true;
  window.fetch=async(input,init)=>{const response=await original(input,init);if(initial&&String(input).endsWith('/sample-project/document')&&(!init?.method||init.method==='GET')){initial=false;const data=await response.json();data.document.acoustics={analysisId:null,segments:lead?[{id:'manual-lead',beginMs:1000,endMs:2000}]:[],backingAnalysisId:null,backingSegments:[{id:'manual-backing',beginMs:3000,endMs:4000}]};return Response.json(data);}return response;};
 },{lead});
 await page.goto('/projects/sample-project/edit');await page.getByRole('button',{name:'音频处理',exact:true}).click();
 await page.getByRole('combobox',{name:'波形／声谱图音源',exact:true}).selectOption('backing');
 const backing=page.locator('[data-segment-id="manual-backing"]');await backing.click();await expect(backing).toBeFocused();
 await expect(page.getByRole('button',{name:'定位选区',exact:true})).toBeEnabled();await page.getByRole('button',{name:'定位选区',exact:true}).click();
 await expect(page.getByRole('button',{name:'循环选区',exact:true})).toBeEnabled();await page.getByRole('button',{name:'循环选区',exact:true}).click();
 await backing.click();await page.keyboard.press('Delete');await expect(backing).toHaveCount(0);
 await page.getByRole('button',{name:'撤销',exact:true}).click();await expect(backing).toBeVisible();
 await page.getByRole('button',{name:'重做',exact:true}).click();await expect(backing).toHaveCount(0);
 await page.getByRole('button',{name:'撤销',exact:true}).click();await page.getByRole('button',{name:'保存',exact:true}).click();
 await expect.poll(()=>page.evaluate(async()=>{const data=await(await fetch('/api/v1/projects/sample-project/document')).json();return data.document.acoustics;})).toEqual({analysisId:null,segments:lead?[{id:'manual-lead',beginMs:1000,endMs:2000}]:[],backingAnalysisId:null,backingSegments:[{id:'manual-backing',beginMs:3000,endMs:4000}]});
 expect(energy).toEqual([]);await expect(page.getByRole('combobox',{name:'播放音源',exact:true}).locator('option[value=backing]')).toHaveCount(0);
});
