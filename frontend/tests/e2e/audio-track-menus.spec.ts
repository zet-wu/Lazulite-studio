import {test,expect} from '@playwright/test';

for(const state of ['none','source','vocal','both'] as const){
 test(`audio track menus use current resources and share keyboard/menu state: ${state}`,async({page})=>{
  if(state==='vocal'||state==='both')await page.addInitScript(({backing})=>{
   const original=window.fetch;
   window.fetch=async(input,init)=>{
    const url=String(input);
    const items=[{id:'lead',audio_id:'lead',source_asset_id:'sample-asset',track_role:'vocal',status:'ready',audio_state:'current',segments:[]},...(backing?[{id:'backing-analysis',audio_id:'shared-raw',source_asset_id:'sample-asset',track_role:'backing',status:'ready',audio_state:'current',segments:[]}]:[])];
    if(url.endsWith('/vocals'))return Response.json({items});
    const response=await original(input,init);
    if(url.endsWith('/sample-project/document')&&(!init?.method||init.method==='GET')){const data=await response.json();data.document.acoustics={analysisId:'lead',segments:[],backingAnalysisId:backing?'backing-analysis':null,backingSegments:[]};return Response.json(data);}
    return response;
   };
  },{backing:state==='both'});
  await page.goto(`/projects/sample-project/edit${state==='none'?'?scenario=no-music':''}`);
  await page.getByRole('button',{name:'音频处理',exact:true}).click();
  const replace=page.locator('[data-top-menu=audio-replace]'),download=page.locator('[data-top-menu=audio-download]');
  await replace.locator('summary').click();
  await expect(replace.getByRole('button',{name:state==='none'?'上传原曲':'替换原曲',exact:true})).toBeEnabled();
  const vocal=replace.getByRole('button',{name:state==='vocal'||state==='both'?'替换人声':'上传人声',exact:true});
  const backing=replace.getByRole('button',{name:state==='both'?'替换背景':'上传背景',exact:true});
  if(state==='none'){await expect(vocal).toBeDisabled();await expect(backing).toBeDisabled();}else{await expect(vocal).toBeEnabled();await expect(backing).toBeEnabled();}
  await download.locator('summary').click();await expect(replace).not.toHaveAttribute('open','');
  await expect(page.locator('details[data-top-menu][open]')).toHaveCount(1);
  if(state==='none')await expect(download.getByRole('button',{name:'下载原曲',exact:true})).toBeDisabled();
  else await expect(download.getByRole('link',{name:'下载原曲',exact:true})).toHaveAttribute('href','/api/v1/projects/sample-project/audio/file');
  if(state==='vocal'||state==='both')await expect(download.getByRole('link',{name:'下载人声',exact:true})).toHaveAttribute('href','/api/v1/projects/sample-project/vocals/lead/file');
  else await expect(download.getByRole('button',{name:'下载人声',exact:true})).toBeDisabled();
  if(state==='both')await expect(download.getByRole('link',{name:'下载背景',exact:true})).toHaveAttribute('href','/api/v1/projects/sample-project/vocals/backing-analysis/file');
  else await expect(download.getByRole('button',{name:'下载背景',exact:true})).toBeDisabled();
  await page.keyboard.press('Escape');await expect(download.locator('summary')).toBeFocused();
  await download.locator('summary').press('Enter');await expect(download).toHaveAttribute('open','');
  if(state!=='none'){await page.keyboard.press('Tab');await expect(download.getByRole('link',{name:'下载原曲',exact:true})).toBeFocused();}
  if(state==='both'){
   await page.locator('[data-top-menu=audio-analysis] > summary').click();await expect(download).not.toHaveAttribute('open','');
   await expect(page.locator('[data-top-menu=audio-analysis] a')).toHaveCount(0);
   for(const theme of ['light','dark']){await page.evaluate(async theme=>{const path='/src/shared/theme.ts';const {applyTheme}=await import(path);applyTheme(theme);},theme);await replace.locator('summary').click();await page.screenshot({path:test.info().outputPath(`track-menus-${theme}.png`)});await page.keyboard.press('Escape');}
  }
 });
}

test('upload backing uses the offset dialog and preserves the lead binding',async({page})=>{
 await page.addInitScript(()=>{
  const original=window.fetch;let initial=true;
  window.fetch=async(input,init)=>{const response=await original(input,init);if(initial&&String(input).endsWith('/sample-project/document')&&(!init?.method||init.method==='GET')){initial=false;const data=await response.json();data.document.acoustics={analysisId:'lead',segments:[{id:'manual-lead',beginMs:100,endMs:800}],backingAnalysisId:null,backingSegments:[]};return Response.json(data);}return response;};
 });
 await page.goto('/projects/sample-project/edit');await page.getByRole('button',{name:'音频处理',exact:true}).click();
 await page.evaluate(async()=>{
  const browser='/src/mocks/browser.ts',msw='/node_modules/.vite/deps/msw.js';const {worker}=await import(browser);const {http,HttpResponse}=await import(msw);
  let job:any=null;
  const lead={id:'lead',audio_id:'lead',source_asset_id:'sample-asset',track_role:'vocal',status:'ready',audio_state:'current',segments:[{id:'manual-lead',beginMs:100,endMs:800}]};
  const backing={id:'uploaded-backing',audio_id:'uploaded-backing',source_asset_id:'sample-asset',track_role:'backing',status:'ready',audio_state:'current',segments:[{id:'bg',beginMs:1000,endMs:2500}]};
  worker.use(http.post('/api/v1/uploads',()=>HttpResponse.json({schema_version:'studio-asset-v1',id:'a'.repeat(32),filename:'backing.wav',content_type:'audio/wav',size_bytes:100,source_start_ms:0,proxy_offset_ms:0,duration_ms:120000,source_duration_ms:120000,status:'ready',asset_hash:'upload'})),
   http.delete('/api/v1/uploads/:id',()=>HttpResponse.json({cancelled:true})),
   http.post('/api/v1/projects/:pid/jobs/vocal',async({request}:any)=>{const {params}=await request.json();if(params.track_role!=='backing'||params.offset_ms!==250)return HttpResponse.json({message:'wrong upload target'},{status:422});job={id:'uploaded-backing',kind:'vocal',status:'succeeded',request:params};return HttpResponse.json(job,{status:202});}),
   http.get('/api/v1/projects/:pid/jobs',()=>HttpResponse.json({schema_version:'studio-job-list-v1',items:job?[job]:[]})),
   http.get('/api/v1/jobs/uploaded-backing/result',()=>HttpResponse.json({kind:'vocal',analysis_id:null,backing_analysis_id:'uploaded-backing'})),
   http.get('/api/v1/projects/:pid/vocals',()=>HttpResponse.json({items:job?[lead,backing]:[lead]})),
   http.get('/api/v1/projects/:pid/vocals/:rid/energy',()=>HttpResponse.json({start_ms:0,step_ms:1000,values:[0,.3,0]})));
 });
 const menu=page.locator('[data-top-menu=audio-replace] > summary');await menu.click();
 const chooser=page.waitForEvent('filechooser');await page.getByRole('button',{name:'上传背景',exact:true}).click();await(await chooser).setFiles({name:'backing.wav',mimeType:'audio/wav',buffer:Buffer.from('fixture')});
 const dialog=page.getByRole('dialog',{name:'背景偏移',exact:true});await expect(dialog).toBeVisible();await dialog.getByRole('spinbutton').fill('250');await dialog.getByRole('button',{name:'应用',exact:true}).click();
 await expect(dialog).toHaveCount(0);await expect(menu).toBeFocused();
 await expect.poll(()=>page.evaluate(async()=>{const data=await(await fetch('/api/v1/projects/sample-project/document')).json();return data.document.acoustics;})).toEqual({analysisId:'lead',segments:[{id:'manual-lead',beginMs:100,endMs:800}],backingAnalysisId:'uploaded-backing',backingSegments:[{id:'bg',beginMs:1000,endMs:2500}]});
});
