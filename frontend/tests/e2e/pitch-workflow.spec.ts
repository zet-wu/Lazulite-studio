import {test,expect,type Page} from '@playwright/test';
import {loadTimeline} from '../fixtures/timeline-setup';
async function preference(page:Page,key:string,value:string){await page.evaluate(async({key,value})=>{const path='/src/adapters/preferences.ts';const {savePreference}=await import(path);await savePreference(key,value);},{key,value});}
async function pitchFixture(page:Page,cached:boolean) {
 await page.addInitScript(cached=>{
  const original=window.fetch;
  let pitchJob:any=null;
  window.fetch=async(input,init)=>{
   const url=String(input);
   if(url.endsWith('/projects/sample-project/vocals'))return Response.json({items:[{id:'background',audio_id:'background',source_asset_id:'sample-asset',track_role:'backing',status:'ready',audio_state:'current',duration_ms:120000,sample_rate:48000,model:{model:'Demucs'},segments:[]},{id:'synthetic',audio_id:'synthetic',source_asset_id:'sample-asset',track_role:'vocal',status:'ready',audio_state:'current',duration_ms:120000,sample_rate:48000,model:{model:'Demucs'},segments:[{id:'s1',beginMs:1000,endMs:3000}]}]});
   if(url.includes('/pitch-models'))return Response.json({schema_version:'studio-pitch-models-v1',directory:'/models',editable:false,recommended_model_id:'GAME-1.0-medium',device:{actual:'cpu',preferred:'cpu',label:'CPU'},items:[{id:'GAME-1.0-small',name:'GAME-1.0-small',size:'small',type:'game',status:'ready',languages:['ja'],license:'CC-BY-NC-SA-4.0',release_url:'',download_bytes:1}]});
   if(url.endsWith('/projects/sample-project/jobs/pitch')){
    const params=JSON.parse(String(init?.body)).params;
    pitchJob={id:'pitch-request',kind:'pitch',status:'queued',request:{...params,model:{pitch:{name:'GAME-1.0-small'}},devices:{pitch:{actual:'cpu',preferred:'cpu',label:'CPU'}}}};
    (window as any).__pitchParams=params;
    return Response.json(pitchJob,{status:202});
   }
   if(url.endsWith('/projects/sample-project/jobs') && pitchJob)return Response.json({schema_version:'studio-job-list-v1',items:[pitchJob]});
   if(url.endsWith('/jobs/pitch-request/cancel')){pitchJob.status='cancelled';return Response.json(pitchJob);}
   if(url.includes('/projects/sample-project/pitch?'))return cached?Response.json({schema_version:'studio-pitch-v1',job_id:'notes',model_id:'GAME-1.0-small',binding:{project_id:'sample-project',asset_id:'sample-asset',vocal_result_id:'synthetic'},frame_ms:10,language:null,notes:[{onset_ms:1000,offset_ms:2500,pitch:60.25},{onset_ms:2500,offset_ms:3500,pitch:68}],presence_ranges:[]}):Response.json({code:'pitch_not_available',message:'No cached notes',retryable:false},{status:404});
   return original(input,init);
  };
 },cached);
}
for(const theme of ['light','dark'])test(`pitch navigation and ordered reference tracks (${theme})`,async({page})=>{
 await page.setViewportSize({width:1440,height:1000});
 await pitchFixture(page,false);
 await loadTimeline(page,true);
 await preference(page,'lazulite-editor-theme',theme);
 await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
 await page.locator('[data-settings-button]').click();
 const settings=page.getByRole('dialog',{name:'设置',exact:true});
 await settings.getByRole('button',{name:'时间轴',exact:true}).click();
 await settings.getByRole('switch',{name:'音符',exact:true}).check();
 await settings.getByRole('button',{name:'上移 音符',exact:true}).click();
 const grip=settings.getByRole('button',{name:'重排 音符',exact:true});await grip.focus();await page.keyboard.press('ArrowUp');
 expect((await settings.locator('[data-track-id]').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('data-track-id'))))[6]).toBe('pitch');
 await settings.getByRole('switch',{name:'波形',exact:true}).uncheck();
 await page.screenshot({path:test.info().outputPath(`settings-${theme}.png`)});
 await settings.getByRole('button',{name:'关闭设置',exact:true}).click();
 await preference(page,'studio:timeline-layers',JSON.stringify({wave:false,energy:true,segments:true,pitch:true,spectrum:true,line:true,expanded:true,word:true,ruby:true,romanization:true,gap:true,karaoke:true,staging:true,beat:true}));
 // Saved grid is supplied through the same editor command path as the popover.
 await page.getByRole('button',{name:'节拍',exact:true}).click();
 await page.getByLabel('BPM',{exact:true}).fill('120');await page.getByRole('button',{name:'应用',exact:true}).click();
 await expect(page.getByLabel('音符',{exact:true}).filter({has:page.locator('[data-wheel-zoom]')})).toHaveCount(1);
 const plot=page.locator('[data-timeline-plot-area]');
 await expect(plot.locator('[aria-hidden=true]').filter({has:page.locator('[data-playhead]')})).toHaveCount(1);
 await expect(plot).toBeVisible();
 const ruler=page.getByLabel('时间标尺',{exact:true});
 expect(await ruler.evaluate(node=>getComputedStyle(node).position)).toBe('sticky');
 await page.screenshot({path:test.info().outputPath(`audio-${theme}.png`)});
 await page.getByRole('button',{name:'编辑',exact:true}).click();await page.screenshot({path:test.info().outputPath(`editor-${theme}.png`)});
 await page.getByRole('button',{name:'卡拉 OK',exact:true}).click();await page.screenshot({path:test.info().outputPath(`karaoke-${theme}.png`)});
 await page.getByRole('link',{name:'Lazulite Studio',exact:true}).click();
 await expect(page).toHaveURL(/\/projects$/);
 await page.screenshot({path:test.info().outputPath(`projects-${theme}.png`)});
});

for(const theme of ['light','dark'])test(`cached pitch folds without seeking and keeps its model binding (${theme})`,async({page})=>{
 await page.setViewportSize({width:1440,height:1000});
 await pitchFixture(page,true);await loadTimeline(page,true);
 await preference(page,'lazulite-editor-theme',theme);
 await preference(page,'studio:timeline-layers',JSON.stringify({pitch:true,spectrum:true}));
 const note=page.locator('[aria-label="C4 (60.25) · 1000–2500 ms"]');await expect(note).toBeVisible();
 await note.focus();await expect(page.getByRole('tooltip')).toContainText('60.25');await page.keyboard.press('Escape');
 const before=await page.locator('audio').evaluate((audio:HTMLAudioElement)=>audio.currentTime);
 await note.click();expect(await page.locator('audio').evaluate((audio:HTMLAudioElement)=>audio.currentTime)).toBe(before);
 const lane=note.locator('..').locator('..').locator('..');
 expect(await lane.evaluate(node=>node.getBoundingClientRect().height)).toBe(22);
 await page.screenshot({path:test.info().outputPath(`notes-collapsed-${theme}.png`)});
 await preference(page,'studio:timeline-pitch-view','expanded');
 expect(await lane.evaluate(node=>node.getBoundingClientRect().height)).toBe(58);
 await page.screenshot({path:test.info().outputPath(`notes-expanded-${theme}.png`)});
 await page.locator('[data-settings-button]').click();const settings=page.getByRole('dialog',{name:'设置',exact:true});
 await settings.getByRole('button',{name:'时间轴',exact:true}).click();
 await settings.getByRole('button',{name:'重排 音符'}).dragTo(settings.locator('[data-track-id="wave"]'));
 await expect(settings.locator('[data-track-id]').first()).toHaveAttribute('data-track-id','pitch');
 await settings.getByRole('button',{name:'关闭设置',exact:true}).click();
 await page.reload();await expect(page.locator('[data-timeline-plot-area] > div').nth(1)).toHaveAttribute('aria-label','音符');
 await page.locator('[data-top-menu="audio-analysis"] summary').click();await page.getByRole('button',{name:'提取音符',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'提取音符',exact:true});
 await expect(dialog.getByRole('checkbox',{name:'人声',exact:true})).toBeChecked();await expect(dialog.getByRole('checkbox',{name:'背景',exact:true})).toBeChecked();
 await dialog.getByRole('button',{name:'提取音符',exact:true}).click();
 await expect.poll(()=>page.evaluate(()=>(window as any).__pitchParams)).toMatchObject({vocal_result_ids:['synthetic','background'],model_id:'GAME-1.0-small'});
 await expect(page.getByRole('button',{name:'取消任务',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'编辑',exact:true}).click();await page.getByRole('button',{name:'取消任务',exact:true}).click();
 await expect(page.getByRole('button',{name:'取消任务',exact:true})).toHaveCount(0);
});

for(const theme of ['light','dark'])test(`reference focus cannot edit a prior lyric selection (${theme})`,async({page})=>{
 await pitchFixture(page,true);await loadTimeline(page,true);
 await preference(page,'lazulite-editor-theme',theme);
 await preference(page,'studio:timeline-layers',JSON.stringify({pitch:true,spectrum:true}));
 const line=page.locator('[data-assignment-kind="line"] [data-timeline-key]').first();
 await line.press('Enter');
 const outline=page.locator('[data-outline-drag]');
 const before=await outline.allTextContents();
 const note=page.locator('[aria-label="C4 (60.25) · 1000–2500 ms"]');
 await note.focus();await expect(page.getByRole('tooltip')).toContainText('60.25');
 for(const reference of [note,page.getByRole('slider',{name:'波形进度',exact:true})]){
  await reference.focus();await page.keyboard.press('Delete');await page.keyboard.press('Backspace');
  const handled=await reference.evaluate(node=>{
   getSelection()?.removeAllRanges();
   return ['copy','cut','paste'].map(type=>{
    const clipboardData=new DataTransfer();clipboardData.setData('text/plain','unexpected paste');
    return !node.dispatchEvent(new ClipboardEvent(type,{bubbles:true,cancelable:true,clipboardData}));
   });
  });
  expect(handled).toEqual([false,false,false]);
  expect(await outline.allTextContents()).toEqual(before);
 }
 await line.focus();await page.keyboard.press('Delete');await expect(outline).toHaveCount(before.length-1);
 await page.getByRole('button',{name:'撤销',exact:true}).click();expect(await outline.allTextContents()).toEqual(before);
});

for(const theme of ['light','dark'])test(`missing pitch preference retains a keyboard entry without rewriting it (${theme})`,async({page})=>{
 await pitchFixture(page,false);await loadTimeline(page);
 await preference(page,'lazulite-editor-theme',theme);await preference(page,'studio:pitch-model','medium');
 await page.locator('[data-settings-button]').click();
 const settings=page.getByRole('dialog',{name:'设置',exact:true});await settings.getByRole('button',{name:'模型与资源',exact:true}).click();
 const group=settings.getByRole('radiogroup',{name:'音高与音符模型（GAME）',exact:true});
 const entry=group.locator('button:enabled[tabindex="0"]');await expect(entry).toHaveCount(1);
 await entry.focus();await page.keyboard.press('Shift+Tab');await page.keyboard.press('Tab');await expect(entry).toBeFocused();
 const selectedBefore=await page.evaluate(async()=>{const path='/src/adapters/preferences.ts';return (await import(path)).preferences.getItem('studio:pitch-model');});expect(selectedBefore).toBe('medium');
 await page.keyboard.press('ArrowRight');const small=group.getByRole('radio',{name:/GAME-1.0-small/});await expect(small).toBeFocused();await expect(small).toHaveAttribute('aria-checked','true');
});
