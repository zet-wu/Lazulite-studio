import {expect,test} from '@playwright/test';
import {importLyrics} from '../fixtures/import-lyrics';

for(const display of ['advanced','simple','sync','karaoke'])test(`inline reading conversion and atomic undo in ${display}`,async({page},info)=>{
 await page.addInitScript(display=>localStorage.setItem('studio:editor-display',display==='simple'?'simple':'advanced'),display);
 await page.goto('/projects/sample-project/edit?scenario=no-music');
 const xml=await page.evaluate(async()=>{
  const dp='/src/domain/lyric-document.ts',cp='/src/adapters/ttml/lyric-codec.ts';const d=await import(dp),c=await import(cp),doc=d.createLyricDocument();
  doc.lines[0].words=['my',' ','patient'].map((text,i)=>({...d.createWord(text,`wrap-${i}`),beginMs:text.trim()?i*100:null,endMs:text.trim()?i*100+80:null}));
  return c.serializeLyricTtml(doc,{draft:true});
 });
 await importLyrics(page,{name:'wrap.ttml',mimeType:'application/xml',buffer:Buffer.from(xml)});
 if(display==='sync'||display==='karaoke')await page.getByRole('button',{name:display==='sync'?'打轴':'卡拉 OK',exact:true}).click();
 const words=page.locator('main [data-word-id]');
 await words.first().click({position:{x:2,y:2}});await words.last().click({position:{x:2,y:2},modifiers:['Shift']});await page.keyboard.press('r');
 const input=page.getByRole('textbox',{name:'请输入新词正文',exact:true});await expect(input).toBeFocused();await expect(words).toHaveCount(1);
 for(const theme of ['light','dark']){await page.evaluate(async theme=>{const path='/src/shared/theme.ts';const {applyTheme}=await import(path);applyTheme(theme);},theme);await page.screenshot({path:info.outputPath(`ruby-wrap-${theme}.png`)});}
 await page.keyboard.press('Escape');await expect(words).toHaveCount(3);
 await page.keyboard.press('r');await expect(input).toBeFocused();await input.fill('忍耐');await input.press('Enter');await expect(words).toHaveCount(1);
 await expect(page.locator('main [data-ruby-id]')).toHaveCount(2);
 await page.getByRole('button',{name:'撤销',exact:true}).click();await expect(words).toHaveCount(3);
 await page.getByRole('button',{name:'重做',exact:true}).click();await expect(words).toHaveCount(1);
});

test('first outline click settles on measured geometry across variable-height virtual rows',async({page})=>{
 await page.goto('/projects/sample-project/edit?scenario=no-music');
 const xml=await page.evaluate(async()=>{
  const dp='/src/domain/lyric-document.ts',cp='/src/adapters/ttml/lyric-codec.ts';const d=await import(dp),c=await import(cp),doc=d.createLyricDocument();
  doc.lines=Array.from({length:120},(_,i)=>({...d.createLine('',`row-${i}`),words:Array.from({length:3+(i%9)*4},(_,j)=>({...d.createWord(`歌词${i}词${j}`,`w-${i}-${j}`),rubyUnits:j%2?[{id:`r-${i}-${j}`,reading:'ことば',beginMs:null,endMs:null}]:[]}))}));
  return c.serializeLyricTtml(doc,{draft:true});
 });
 await importLyrics(page,{name:'variable.ttml',mimeType:'application/xml',buffer:Buffer.from(xml)});
 for(const index of [85,10,110,45]){
  await page.locator('[data-outline-drag]').nth(index).click();
  const error=()=>page.locator('[data-lyric-list]').evaluate((scroller,id)=>{
   const target=scroller.querySelector<HTMLElement>(`[data-line-id="row-${id}"]`);if(!target)return Infinity;
   const row=target.getBoundingClientRect(),view=scroller.getBoundingClientRect();
   const desired=Math.max(0,Math.min(scroller.scrollHeight-scroller.clientHeight,scroller.scrollTop+row.top-view.top-(row.height>=view.height?0:(view.height-row.height)/2)));
   return Math.abs(scroller.scrollTop-desired);
  },index);
  await expect.poll(error).toBeLessThanOrEqual(2);
  await page.evaluate(()=>new Promise<void>(resolve=>{let n=0;const tick=()=>{if(++n>=20)resolve();else requestAnimationFrame(tick);};requestAnimationFrame(tick);}));
  expect(await error()).toBeLessThanOrEqual(2);
 }
});

test('project import failure uses the global dismissible tray',async({page},info)=>{
 await page.goto('/projects');
 await page.evaluate(async()=>{const bp='/src/mocks/browser.ts',mp='/node_modules/.vite/deps/msw.js';const {worker}=await import(bp),{http,HttpResponse}=await import(mp);worker.use(http.post('/api/v1/project-archives',()=>HttpResponse.json({code:'http_error',message:'无法导入工程：文件不是有效的工程 ZIP 包或内容已损坏',retryable:false,request_id:'test'},{status:422})));});
 await page.locator('input[accept=".lazp"]').setInputFiles({name:'broken.lazp',mimeType:'application/zip',buffer:Buffer.from('broken')});
 const tray=page.locator('[data-floating-tray]');await expect(tray.getByRole('alert')).toContainText('有效的工程 ZIP 包');await expect(page.locator('main [role="alert"]')).toHaveCount(0);
 for(const theme of ['light','dark']){await page.evaluate(async theme=>{const path='/src/shared/theme.ts';const {applyTheme}=await import(path);applyTheme(theme);},theme);await page.screenshot({path:info.outputPath(`archive-error-${theme}.png`)});}
 await tray.getByRole('button',{name:'关闭提示',exact:true}).click();await expect(tray).toHaveCount(0);
});

for(const mode of ['编辑','打轴','卡拉 OK','音频处理'])test(`timeline merge split delete in ${mode}`,async({page})=>{
 await page.addInitScript(()=>{
  const original=window.fetch;
  window.fetch=async(input,init)=>{const response=await original(input,init);if(String(input).endsWith('/sample-project/document')&&(!init?.method||init.method==='GET')){const data=await response.json();data.document.acoustics={backingAnalysisId:null,backingSegments:[],analysisId:'synthetic',segments:[{id:'s1',beginMs:0,endMs:2000}]};return Response.json(data,{headers:response.headers});}return response;};
 });
 await page.goto('/projects/sample-project/edit');
 await importLyrics(page,{name:'timeline.ttml',mimeType:'application/xml',buffer:Buffer.from('<tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="0s" end="2s"><span begin="0s" end="2s">你好</span></p></div></body></tt>')});
 await page.getByRole('button',{name:mode,exact:true}).click();
 for(let i=0;i<6;i++)await page.getByRole('button',{name:'放大波形',exact:true}).click();
 await page.getByRole('button',{name:'时间轴行 L1',exact:true}).click({position:{x:10,y:5}});
 const first=page.getByRole('button',{name:'时间轴词 你好',exact:true});await first.click({position:{x:10,y:5}});
 await first.press('g');await expect(page.getByRole('button',{name:'时间轴词 你',exact:true})).toBeVisible();
 const left=page.getByRole('button',{name:'时间轴词 你',exact:true}),right=page.getByRole('button',{name:'时间轴词 好',exact:true});
 await left.click({position:{x:10,y:5}});await right.click({position:{x:10,y:5},modifiers:['Control']});await right.press('t');
 const merged=page.getByRole('button',{name:'时间轴词 你好',exact:true});await expect(merged).toBeVisible();
 await merged.click({button:'right',position:{x:10,y:5}});await expect(page.getByRole('menuitem',{name:'转为新建词注音',exact:true})).toHaveCount(0);await page.keyboard.press('Escape');
 await merged.press('Delete');await expect(merged).toHaveCount(0);
});
