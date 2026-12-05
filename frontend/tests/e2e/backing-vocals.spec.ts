import {setTimelineLayer} from '../fixtures/timeline-setup';
import {expect,test} from '@playwright/test';

test('separation options validate weight, remember it and retain dialog keyboard focus',async({page})=>{
 await page.goto('/projects/sample-project/edit');
 await page.getByRole('button',{name:'音频处理',exact:true}).click();
 const trigger=page.getByRole('button',{name:'分离人声',exact:true});
 await trigger.click();
 const dialog=page.getByRole('dialog',{name:'分离人声',exact:true});
 await expect(dialog.getByRole('button',{name:'取消',exact:true})).toBeFocused();
 await dialog.getByRole('switch',{name:'分离背景',exact:true}).check();
 const weight=dialog.getByRole('spinbutton',{name:'中置强度 w',exact:true});
 await weight.fill('4');await expect(dialog.getByRole('button',{name:'开始分离',exact:true})).toBeDisabled();
 await weight.fill('1.7');await expect(dialog.getByRole('button',{name:'开始分离',exact:true})).toBeEnabled();
 await dialog.getByRole('switch',{name:'STFT 中置',exact:true}).uncheck();await expect(weight).toBeDisabled();
 await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(trigger).toBeFocused();
 await trigger.click();await expect(weight).toHaveValue('1.7');await expect(weight).toBeDisabled();
 await dialog.getByRole('switch',{name:'STFT 中置',exact:true}).check();
 for(let index=0;index<14;index++){await page.keyboard.press('Tab');await expect(dialog.locator(':focus')).toHaveCount(1);}
 for(const theme of ['light','dark']){
  await page.evaluate(async theme=>{const path='/src/shared/theme.ts';const {applyTheme}=await import(path);applyTheme(theme);},theme);
  await page.screenshot({path:test.info().outputPath(`separation-${theme}.png`)});
 }
});

test('adopts both results atomically and selects backing by analysis ID for playback and local alignment',async({page})=>{
 await page.addInitScript(()=>{const original=window.fetch;window.fetch=async(input,init)=>{const response=await original(input,init);if(String(input).endsWith('/capabilities')){const data=await response.json();for(const item of data.items)if(item.id==='job.alignment')item.enabled=true;return Response.json(data);}return response;};});
 await page.goto('/projects/sample-project/edit');
 await page.getByRole('button',{name:'音频处理',exact:true}).click();
 await page.evaluate(async()=>{
  const browser='/src/mocks/browser.ts',msw='/node_modules/.vite/deps/msw.js';
  const {worker}=await import(browser);const {http,HttpResponse}=await import(msw);
  let job:any=null;
  const base={source_asset_id:'sample-asset',status:'ready',audio_state:'current',duration_ms:120000,model:{model:'fixture'},sample_rate:44100};
  const results=[{...base,id:'lead',audio_id:'lead',track_role:'vocal',segments:[{id:'v',beginMs:1000,endMs:2500}]},
   {...base,id:'backing-analysis',audio_id:'backing-raw',track_role:'backing',backing_config:{lead_model:'bs-karaoke',vocal_model:'demucs',stft_mid:true,mid_weight:1},segments:[{id:'bg',beginMs:3000,endMs:4000}]}];
  worker.use(http.post('/api/v1/projects/:pid/jobs/vocal',async({request}:any)=>{
   const body=await request.json();if(!body.params.extract_backing)return HttpResponse.json({message:'Missing backing request'},{status:422});
   job={id:'cascade',kind:'vocal',status:'succeeded',request:body.params};return HttpResponse.json(job,{status:202});}),
   http.get('/api/v1/projects/:pid/jobs',()=>HttpResponse.json({schema_version:'studio-job-list-v1',items:job?[job]:[]})),
   http.get('/api/v1/jobs/cascade/result',()=>HttpResponse.json({kind:'vocal',analysis_id:'lead',backing_analysis_id:'backing-analysis'})),
   http.get('/api/v1/projects/:pid/vocals',()=>HttpResponse.json({items:job?results:[]})),
   http.get('/api/v1/projects/:pid/vocals/:vid/energy',()=>HttpResponse.json({start_ms:0,step_ms:1000,values:[0,.4,.1,0,.3]})),
   http.post('/api/v1/projects/:pid/jobs/alignment',()=>HttpResponse.json({id:'alignment-backing',kind:'alignment',status:'queued'},{status:202})),
   http.get('/api/v1/alignment-models',()=>HttpResponse.json({items:[{id:'fixture',type:'mms',name:'Fixture',status:'ready'}]})),
   http.get('/api/v1/projects/:pid/alignment-preview',()=>HttpResponse.json({model_preview:'preview',line_count:1,skipped_count:0,unknown_count:0,hint_count:0,emitting_count:2})));
 });
 await page.getByRole('button',{name:'分离人声',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'分离人声',exact:true});await dialog.getByRole('switch',{name:'分离背景',exact:true}).check();
 await dialog.getByRole('button',{name:'开始分离',exact:true}).click();await expect(dialog).toHaveCount(0);
 await expect.poll(()=>page.evaluate(async()=>{const data=await(await fetch('/api/v1/projects/sample-project/document')).json();return [data.document.acoustics.analysisId,data.document.acoustics.backingAnalysisId];})).toEqual(['lead','backing-analysis']);
 await expect(page.getByRole('combobox',{name:'声学轨道',exact:true})).toHaveCount(0);
 const playback=page.getByRole('combobox',{name:'播放音源',exact:true});await playback.selectOption('backing');
 await expect(page.locator('audio')).toHaveAttribute('src',/vocal=backing-analysis/);
 await setTimelineLayer(page,'声谱图',true);
 const backingEnergy=page.waitForRequest(request=>request.url().includes('/vocals/backing-analysis/energy'));
 const tracks=page.getByRole('combobox',{name:'波形／声谱图音源',exact:true});await tracks.selectOption('backing');
 await backingEnergy;
 await expect(page.locator('[data-segment-id="bg"]')).toBeVisible();
 await page.locator('[data-segment-id="bg"]').click();await expect(page.locator('[data-segment-id="bg"]')).toHaveAttribute('aria-pressed','true');await expect(page.locator('[data-segment-id="bg"]')).toBeFocused();await page.keyboard.press('Delete');await expect(page.locator('[data-segment-id="bg"]')).toHaveCount(0);
 await page.getByRole('button',{name:'保存',exact:true}).click();
 await expect.poll(()=>page.evaluate(async()=>{const data=await(await fetch('/api/v1/projects/sample-project/document')).json();return [data.document.acoustics.segments.length,data.document.acoustics.backingSegments.length];})).toEqual([1,0]);
 await page.getByRole('button',{name:'撤销',exact:true}).click();await expect(page.locator('[data-segment-id="bg"]')).toBeVisible();
 await page.getByRole('button',{name:'自动对齐',exact:true}).click();
 const alignment=page.getByRole('dialog',{name:'自动对齐',exact:true});await alignment.getByRole('combobox',{name:'对齐音频来源',exact:true}).selectOption('backing');
 await expect(alignment.getByRole('combobox',{name:'对齐音频来源',exact:true})).toHaveValue('backing');
 for(const theme of ['light','dark']){
  await page.evaluate(async theme=>{const path='/src/shared/theme.ts';const {applyTheme}=await import(path);applyTheme(theme);},theme);
  await page.screenshot({path:test.info().outputPath(`alignment-${theme}.png`)});
 }
 await alignment.getByRole('combobox').first().selectOption('fixture');
 const request=page.waitForRequest(request=>request.url().endsWith('/jobs/alignment'));
 await alignment.getByRole('button',{name:'开始对齐',exact:true}).click();
 expect((await request).postDataJSON()).toMatchObject({params:{audio_source:'vocals',vocal_result_id:'backing-analysis'}});
});


test('missing backing model blocks submission and keeps long reasons usable',async({page})=>{
 await page.addInitScript(()=>{const original=window.fetch;window.fetch=async(input,init)=>{const response=await original(input,init);if(String(input).endsWith('/capabilities')){const data=await response.json();for(const item of data.items)if(item.id==='job.alignment')item.enabled=true;return Response.json(data);}return response;};});
 await page.goto('/projects/sample-project/edit?scenario=missing-vocal-model');
 await page.getByRole('button',{name:'音频处理',exact:true}).click();
 await page.getByRole('button',{name:'分离人声',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'分离人声',exact:true});
 await dialog.getByRole('switch',{name:'分离背景',exact:true}).check();
 await expect(dialog.getByText('Missing weights',{exact:true})).toBeVisible();
 await expect(dialog.getByRole('button',{name:'开始分离',exact:true})).toBeDisabled();
 await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);
 await page.getByRole('button',{name:'自动对齐',exact:true}).click();
 for(const theme of ['light','dark']){
  await page.evaluate(async theme=>{const path='/src/shared/theme.ts';const {applyTheme}=await import(path);applyTheme(theme);},theme);
  await page.screenshot({path:test.info().outputPath(`alignment-unbound-${theme}.png`)});
 }
});
