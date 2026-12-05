import { expect,test } from '@playwright/test';
import {loadTimeline} from '../fixtures/timeline-setup';
import { importLyrics } from '../fixtures/import-lyrics';
const xml=`<tt xmlns="http://www.w3.org/ns/ttml" xmlns:tts="http://www.w3.org/ns/ttml#styling" xmlns:studio="urn:lazulite:studio:draft"><body><p xml:id="a" begin="4" end="7"><span studio:id="w" tts:ruby="container" begin="4" end="5"><span tts:ruby="base">愛</span><span tts:ruby="textContainer"><span studio:id="r1" tts:ruby="text" begin="4.2" end="4.3">あ</span><span studio:id="r2" tts:ruby="text" begin="4.9" end="5">い</span></span></span><span studio:id="b" begin="5.6" end="7">●</span></p><p xml:id="c" begin="10" end="11"><span studio:id="cw" begin="10" end="11">C</span></p></body></tt>`;
async function load(page:import('@playwright/test').Page){await page.setViewportSize({width:1440,height:1000});await page.goto('/projects/sample-project/edit');await importLyrics(page,{name:'karaoke.ttml',mimeType:'application/xml',buffer:Buffer.from(xml)});await page.getByRole('button',{name:'卡拉 OK',exact:true}).click();}
test('yellow slots insert once on double click, share cue properties and keep original literal circles',async({page},info)=>{
 await load(page);
 for(const theme of ['light','dark']){await page.evaluate(async theme=>{const path='/src/shared/theme.ts';const {applyTheme}=await import(path);applyTheme(theme);},theme);await page.screenshot({path:info.outputPath(`karaoke-${theme}.png`)});}
 await page.getByRole('button',{name:'插入行内导唱',exact:true}).dblclick();
 await expect(page.locator('main [data-cue-id]')).toHaveCount(1);
 await expect(page.getByLabel('导唱开始秒数')).toHaveValue('5');
 await page.getByLabel('导唱结束秒数').fill('5.4');await page.getByLabel('导唱结束秒数').press('Tab');
 await expect(page.getByRole('button',{name:'插入行内导唱',exact:true})).toHaveCount(0);
 await expect(page.locator('main [data-word-id="b"]')).toHaveText('●');
 await page.locator('main [data-cue-id]').dblclick();await page.locator('main').getByRole('textbox',{name:'导唱文字',exact:true}).fill('●●');await page.locator('main').getByRole('textbox',{name:'导唱文字',exact:true}).press('Enter');
 await expect(page.locator('main [data-cue-id]')).toHaveText('●●');
 await page.locator('main [data-cue-id]').first().click();await page.locator('main').focus();await page.keyboard.press('Delete');await expect(page.getByRole('button',{name:'插入行内导唱',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'撤销',exact:true}).click();await expect(page.locator('main [data-cue-id]')).toHaveText('●●');

 await page.locator('[data-top-menu="view"] summary').click();await page.getByRole('button',{name:'夜间模式',exact:true}).click();
});
test('auto insertion is idempotent and export ZIP can return from focused validation',async({page})=>{
 await load(page);await page.locator('[data-top-menu="cue-tools"] summary').click();await page.getByRole('button',{name:'自动插入导唱符',exact:true}).click();await page.getByRole('button',{name:'插入',exact:true}).click();await expect(page.locator('main [data-cue-id]')).toHaveCount(3);
 await page.locator('[data-top-menu="cue-tools"] summary').click();await page.getByRole('button',{name:'自动插入导唱符',exact:true}).click();await page.getByRole('button',{name:'插入',exact:true}).click();await expect(page.locator('main [data-cue-id]')).toHaveCount(3);
 await page.getByRole('button',{name:'文件打包',exact:true}).click();await page.getByLabel('导出格式',{exact:true}).selectOption('nicokara');await expect(page.locator('#output-panel-lyrics').getByRole('status')).toContainText('将导出 1 个文件');await expect(page.locator('#output-panel-lyrics')).not.toContainText('阻塞问题');
 const download=page.waitForEvent('download');await page.getByRole('button',{name:'导出 NicoKara',exact:true}).click();expect((await download).suggestedFilename()).toMatch(/-nicokara.zip$/);
 await expect(page.getByLabel('校验格式筛选')).toHaveValue('current');await expect(page.getByLabel('导出格式')).toHaveValue('nicokara');
});
test('timeline cue selects shared properties, resizes within range and rejects out of bounds',async({page})=>{
 await load(page);await page.getByRole('button',{name:'添加行前导唱',exact:true}).first().click();
 const cue=page.getByRole('button',{name:'时间轴导唱 ●',exact:true});await cue.click();await expect(page.getByLabel('导唱开始秒数')).toHaveValue('3');
 await page.getByRole('checkbox',{name:'吸附',exact:true}).uncheck();
 const handle=cue.getByRole('button',{name:'导唱开始端点'}),box=(await handle.boundingBox())!;
 await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+box.width/2-8,box.y+box.height/2);await page.mouse.up();
 expect(Number(await page.getByLabel('导唱开始秒数').inputValue())).toBeLessThan(3);
 const before=await page.getByLabel('导唱开始秒数').inputValue(),again=(await handle.boundingBox())!;
 await page.mouse.move(again.x+again.width/2,again.y+again.height/2);await page.mouse.down();await page.mouse.move(again.x+again.width/2-100,again.y+again.height/2);await page.mouse.up();
 await expect(page.getByLabel('导唱开始秒数')).toHaveValue(before);
});
test('fresh selected-output validation locates a retimed cue and returns after repair',async({page})=>{
 await load(page);await page.getByRole('button',{name:'插入行内导唱',exact:true}).click();
 await page.locator('main [data-word-id="b"]').click();await page.getByLabel('选中对象开始秒数').fill('5.2');await page.getByLabel('选中对象开始秒数').press('Tab');
 await page.getByRole('button',{name:'文件打包',exact:true}).click();await page.getByLabel('导出格式',{exact:true}).selectOption('nicokara');await expect(page.locator('#output-panel-lyrics')).toContainText('阻塞问题');
 await page.locator('#validation-panel-lyrics').getByRole('button',{name:/^时间范围 ·/}).click();await page.getByRole('button',{name:/^第 1 行 · 1 项/}).click();await page.getByRole('button',{name:/导唱双端必须位于原空隙内且具有正时长/}).click();
 await expect(page.getByLabel('导唱结束秒数')).toHaveValue('5.6');await page.getByLabel('导唱结束秒数').fill('5.1');await page.getByLabel('导唱结束秒数').press('Tab');
 await page.getByRole('button',{name:'文件打包',exact:true}).click();await expect(page.locator('#output-panel-lyrics')).not.toContainText('阻塞问题');
});
test('automatic dialog cancels drafts, checks thresholds and undoes insertion as one change',async({page})=>{
 await load(page);await expect(page.getByRole('button',{name:'下载项目',exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'重开项目',exact:true})).toHaveCount(0);
 await page.locator('[data-top-menu="cue-tools"] summary').click();await page.getByRole('button',{name:'默认导唱符',exact:true}).click();await expect(page.getByLabel('行前阈值',{exact:true})).toHaveCount(0);await page.getByRole('button',{name:'关闭默认导唱符'}).click();
 await page.locator('[data-top-menu="cue-tools"] summary').click();await page.getByRole('button',{name:'自动插入导唱符',exact:true}).click();await page.getByLabel('行前阈值',{exact:true}).fill('0');await page.getByRole('button',{name:'关闭自动插入导唱符'}).click();await expect(page.locator('main [data-cue-id]')).toHaveCount(0);
 await page.locator('[data-top-menu="cue-tools"] summary').click();await page.getByRole('button',{name:'自动插入导唱符',exact:true}).click();await expect(page.getByLabel('行前阈值',{exact:true})).toHaveValue('3000');await page.getByLabel('行前阈值',{exact:true}).fill('');await page.getByRole('button',{name:'插入',exact:true}).click();await expect(page.getByRole('dialog').getByRole('alert')).toContainText('非负整数');
 await page.getByLabel('行前阈值',{exact:true}).fill('0');await page.getByRole('button',{name:'插入',exact:true}).click();await expect(page.locator('main [data-cue-id]')).toHaveCount(4);
 await page.getByRole('button',{name:'撤销',exact:true}).click();await expect(page.locator('main [data-cue-id]')).toHaveCount(0);
 await page.locator('[data-top-menu="cue-tools"] summary').click();await page.getByRole('button',{name:'自动插入导唱符',exact:true}).click();await expect(page.getByLabel('行前阈值',{exact:true})).toHaveValue('3000');
});
test('singer marker drafts cancel locally and apply dependencies in one undo',async({page})=>{
 await load(page);
 const source=xml.replace('<tt xmlns=', '<tt xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns=').replace('<body>','<head><metadata><ttm:agent xml:id="singer" type="person"><ttm:name>A</ttm:name></ttm:agent></metadata></head><body>').replace('<p xml:id="a"','<p ttm:agent="singer" xml:id="a"');
 await importLyrics(page,{name:'singer.ttml',mimeType:'application/xml',buffer:Buffer.from(source)});await page.getByRole('button',{name:'卡拉 OK',exact:true}).click();
 await page.getByRole('button',{name:'NicoKara 歌手标记管理',exact:true}).click();await expect(page.getByLabel('触发标记',{exact:true})).toHaveValue('【A】');
 await page.getByLabel('触发标记',{exact:true}).fill('cancel');await page.getByRole('button',{name:'关闭NicoKara 歌手标记管理'}).click();await page.getByRole('button',{name:'NicoKara 歌手标记管理',exact:true}).click();await expect(page.getByLabel('触发标记',{exact:true})).toHaveValue('【A】');
 const dialog=page.getByRole('dialog',{name:'NicoKara 歌手标记管理',exact:true});
 await dialog.getByRole('switch',{name:'NoDecor',exact:true}).uncheck();
 await dialog.getByRole('switch',{name:'ForceWipeDecor',exact:true}).check();
 await dialog.getByRole('switch',{name:'跳过生成',exact:true}).check();
 await expect(dialog.getByLabel('触发标记',{exact:true})).toBeDisabled();
 await dialog.getByRole('switch',{name:'跳过生成',exact:true}).uncheck();
 await dialog.getByLabel('触发标记',{exact:true}).fill('【Applied】');
 await dialog.getByRole('button',{name:'应用',exact:true}).click();await expect(dialog).toHaveCount(0);
 await page.getByRole('button',{name:'NicoKara 歌手标记管理',exact:true}).click();
 await expect(dialog.getByLabel('触发标记',{exact:true})).toHaveValue('【Applied】');await expect(dialog.getByRole('switch',{name:'ForceWipeDecor',exact:true})).toBeChecked();
 await page.keyboard.press('Escape');await page.getByRole('button',{name:'撤销',exact:true}).click();
 await page.getByRole('button',{name:'NicoKara 歌手标记管理',exact:true}).click();
 await expect(dialog.getByLabel('触发标记',{exact:true})).toHaveValue('【A】');await expect(dialog.getByRole('switch',{name:'NoDecor',exact:true})).toBeChecked();
});
test('compact karaoke keeps multiline Ruby and cue editing while returning to the sync layout',async({page})=>{
 await load(page);await page.setViewportSize({width:1000,height:1000});
 const source=xml.replace('</p><p xml:id="c"',Array.from({length:10},(_,i)=>`<span studio:id="more-${i}" begin="${8+i*2}" end="${9+i*2}">多个正文</span>`).join('')+'</p><p xml:id="c"').replace('end="7"><span','end="30"><span').replace('>あ<','>ながいよみ<');
 await importLyrics(page,{name:'wrapped.ttml',mimeType:'application/xml',buffer:Buffer.from(source)});await page.getByRole('button',{name:'打轴',exact:true}).click();
 const positions=()=>page.locator('main [data-word-id]').evaluateAll(nodes=>nodes.map(node=>{const box=node.getBoundingClientRect();return [box.x,box.y,box.height];}));const original=await positions();expect(new Set(original.map(box=>box[1])).size).toBeGreaterThan(2);
 await page.getByRole('button',{name:'卡拉 OK',exact:true}).click();await page.locator('[data-top-menu="cue-tools"] summary').click();await page.getByRole('button',{name:'自动插入导唱符',exact:true}).click();await page.getByRole('button',{name:'插入',exact:true}).click();
 const cue=page.locator('main [data-cue-id]').first();await cue.dblclick();const input=page.locator('main').getByRole('textbox',{name:'导唱文字',exact:true});await input.fill('●●●');
 await input.press('Enter');await page.getByRole('button',{name:'打轴',exact:true}).click();expect(await positions()).toEqual(original);
});

for(const mode of ['编辑','打轴','音频处理']) test(`timeline cue selection and context menu stay in ${mode}, with delete and undo`,async({page})=>{
 await page.setViewportSize({width:1440,height:1000});await loadTimeline(page);
 await importLyrics(page,{name:'karaoke.ttml',mimeType:'application/xml',buffer:Buffer.from(xml)});
 await page.getByRole('button',{name:'卡拉 OK',exact:true}).click();
 await page.getByRole('button',{name:'添加行前导唱',exact:true}).first().click();
 const cue=page.getByRole('button',{name:'时间轴导唱 ●',exact:true});
 await page.locator('main [data-word-id="w"]').click();
 await page.getByLabel('工作模式',{exact:true}).getByRole('button',{name:mode,exact:true}).click();
 await expect(cue).toHaveAttribute('aria-pressed','false');
 await cue.click({button:'right'});
 const menu=page.getByRole('menu',{name:'导唱操作'});
 await expect(menu.getByRole('menuitem')).toHaveCount(1);
 await expect(menu.getByRole('menuitem',{name:'删除导唱',exact:true})).toBeVisible();
 await expect(cue).toHaveAttribute('aria-pressed','true');
 await expect(page.getByLabel('工作模式',{exact:true}).getByRole('button',{name:mode,exact:true})).toHaveAttribute('aria-current','page');
 await page.keyboard.press('Escape');await expect(cue).toBeFocused();
 await page.keyboard.press('Shift+F10');await expect(menu).toBeVisible();
 await page.keyboard.press('Enter');await expect(cue).toHaveCount(0);
 await expect(page.getByLabel('工作模式',{exact:true}).getByRole('button',{name:mode,exact:true})).toHaveAttribute('aria-current','page');
 await page.getByRole('button',{name:'撤销',exact:true}).click();await expect(cue).toHaveCount(1);
 await cue.click();await expect(cue).toHaveAttribute('aria-pressed','true');
 await expect(page.getByLabel('工作模式',{exact:true}).getByRole('button',{name:mode,exact:true})).toHaveAttribute('aria-current','page');
 for(const key of ['Enter','Space']) {await cue.focus();await cue.press(key);await expect(cue).toHaveAttribute('aria-pressed','true');await expect(page.getByLabel('工作模式',{exact:true}).getByRole('button',{name:mode,exact:true})).toHaveAttribute('aria-current','page');}
});

for(const mode of ['编辑','音频处理']) for(const custom of [false,true]) test(`mouse-selected timeline cue receives ${custom?'custom remove':'Delete'} in ${mode}`,async({page},info)=>{
 if(custom)await page.addInitScript(()=>localStorage.setItem('lazulite-shortcuts',JSON.stringify({remove:{code:'Backspace',ctrl:false,meta:false,alt:true,shift:false}})));
 await page.setViewportSize({width:1440,height:1000});await loadTimeline(page);
 await importLyrics(page,{name:'karaoke.ttml',mimeType:'application/xml',buffer:Buffer.from(xml)});
 await page.getByRole('button',{name:'卡拉 OK',exact:true}).click();
 await page.getByRole('button',{name:'添加行前导唱',exact:true}).first().click();
 await page.locator('main [data-word-id="w"]').click();
 await page.getByLabel('工作模式',{exact:true}).getByRole('button',{name:mode,exact:true}).click();
 const cue=page.getByRole('button',{name:'时间轴导唱 ●',exact:true}),remove=custom?'Alt+Backspace':'Delete';
 for(const target of [cue,cue.getByRole('button',{name:'导唱开始端点',exact:true}),cue.getByRole('button',{name:'导唱结束端点',exact:true})]){
  await target.click();await expect(cue).toHaveAttribute('aria-pressed','true');await expect(target).toBeFocused();
  await page.keyboard.press(remove);await expect(cue).toHaveCount(0);
  await page.getByRole('button',{name:'撤销',exact:true}).click();await expect(cue).toHaveCount(1);
 }
 await expect(page.locator('[data-outline-drag]')).toHaveCount(2);
 await info.attach('selected-cue-focus',{body:JSON.stringify({mode,binding:remove,targets:['cue','begin-handle','end-handle'],deleted_and_undone:true}),contentType:'application/json'});
});
