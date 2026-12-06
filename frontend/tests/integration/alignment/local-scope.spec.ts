import {expect,test} from '@playwright/test';

test.beforeEach(async({page})=>{
 const pid='music-packaging',url=`/api/v1/projects/${pid}/document`;
 const before=await(await page.request.get(url)).json();
 const xml='<tt xmlns="http://www.w3.org/ns/ttml" xmlns:studio="urn:lazulite:studio:draft"><body><p xml:id="selected" begin="0.5" end="2"><span studio:id="a" begin="0.5" end="1">a</span><span studio:id="b" begin="1" end="2">b</span></p><p xml:id="keep" begin="6" end="7"><span studio:id="c" begin="6" end="7">keep</span></p></body></tt>';
 const snapshot={...before.document,lyrics:{draftTtml:xml},lineOrder:[],karaoke:{...before.document.karaoke,lineGroups:{selected:'main',keep:'main'},cues:[]},editing:{syncStops:{},emptyBeats:{},ignoredSyncLineIds:[],skippedAlignmentLineIds:['selected','keep']}};
 expect((await page.request.put(url,{headers:{origin:'http://127.0.0.1:5175','if-match':before.revision},data:{schema_version:before.schema_version,project_id:pid,revision:before.revision,document:snapshot}})).ok()).toBeTruthy();
});

test('local alignment overrides skipped rows, snapshots source/crop options and preserves unrelated timing through save and undo',async({page},info)=>{
 const pid='music-packaging',url=`/api/v1/projects/${pid}/document`;
 const asset=(await(await page.request.get(`/api/v1/projects/${pid}`)).json()).asset.id;
 let params:any=null,ack=false;
 await page.route('**/api/v1/capabilities',route=>route.fulfill({json:{schema_version:'studio-capabilities-v1',items:[{id:'job.alignment',enabled:true,reason:null}]}}));
 const job=()=>({id:'local',project_id:pid,kind:'alignment',status:'succeeded',request:params,result_available:true,acknowledged_state:ack?'applied':null});
 await page.route(`**/api/v1/projects/${pid}/jobs`,route=>route.fulfill({json:{schema_version:'studio-job-list-v1',items:params?[job()]:[]}}));
 await page.route(`**/api/v1/projects/${pid}/jobs/alignment`,route=>{params=route.request().postDataJSON().params;return route.fulfill({status:202,json:job()});});
 await page.route('**/api/v1/jobs/local/acknowledge',route=>{ack=true;return route.fulfill({json:job()});});
 await page.route('**/api/v1/jobs/local/result',route=>route.fulfill({json:{kind:'alignment',binding:{project_id:pid,revision:params.revision,asset_id:asset},selection:['a','b'],acoustics:null,scope:['a','b'].map(id=>({object_id:id,word_id:id,line_id:'selected',kind:'word',target_ids:[id]})),mapping:['a','b'].map(id=>({unit_id:id,object_id:id,word_id:id,line_id:'selected',kind:'word'})),alignment:{schema:'lazulite-japanese-result-v1',units:['a','b'].map((id,i)=>({unit_id:id,line_id:'selected',proposed_timing:{start:{time:.6+i*.7,source:'test'},end:{time:1.2+i*.7,source:'test'}}}))}}}));
 await page.goto(`/projects/${pid}/edit`);
 await page.locator('[data-outline-drag]').first().click({button:'right'});
 await page.getByRole('menuitem',{name:'局部对齐',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'局部对齐',exact:true});await expect(dialog).toBeVisible();
 await expect(dialog.getByRole('switch',{name:'人声片段裁切',exact:true})).toBeChecked();
 await dialog.getByRole('combobox',{name:'对齐音频来源',exact:true}).selectOption('original');
 await dialog.getByRole('switch',{name:'人声片段裁切',exact:true}).uncheck();
 await dialog.getByRole('combobox',{name:'对齐模型',exact:true}).selectOption({label:'model · torchaudio-mms-fa'});
 await expect(dialog.getByRole('button',{name:'开始对齐',exact:true})).toBeEnabled();
 for(const theme of ['light','dark']){await page.evaluate(async theme=>{const path='/src/shared/theme.ts';const {applyTheme}=await import(path);applyTheme(theme);},theme);await page.screenshot({path:info.outputPath(`local-alignment-${theme}.png`)});}
 await dialog.getByRole('button',{name:'开始对齐',exact:true}).click();
 await expect.poll(()=>params).toMatchObject({scope_ids:['a','b'],scope_envelope_ids:['selected'],audio_source:'original',crop_vocals:false});
 await expect.poll(async()=> (await(await page.request.get(url)).json()).document.lyrics.draftTtml).toContain('begin="00:00.600"');
 const saved=(await(await page.request.get(url)).json()).document.lyrics.draftTtml;expect(saved).toContain('begin="00:06.000"');
 await page.getByRole('button',{name:'撤销',exact:true}).click();await expect.poll(async()=> (await(await page.request.get(url)).json()).document.lyrics.draftTtml).toContain('begin="00:00.500"');
 await page.getByRole('button',{name:'重做',exact:true}).click();await expect.poll(async()=> (await(await page.request.get(url)).json()).document.lyrics.draftTtml).toBe(saved);
 await page.reload();await page.getByRole('button',{name:'编辑',exact:true}).click();
 await expect(page.getByRole('textbox',{name:'词 keep',exact:true})).toBeVisible();
});

test('selected timeline words share local alignment with canvas and timing options follow sync mode',async({page})=>{
 await page.route('**/api/v1/capabilities',route=>route.fulfill({json:{schema_version:'studio-capabilities-v1',items:[{id:'job.alignment',enabled:true,reason:null}]}}));
 await page.goto('/projects/music-packaging/edit');
 await page.getByRole('button',{name:'编辑',exact:true}).click();
 await page.locator('[data-outline-drag]').first().click();
 const a=page.getByRole('button',{name:'时间轴词 a',exact:true}),b=page.getByRole('button',{name:'时间轴词 b',exact:true});
 await a.click();await b.click({modifiers:['ControlOrMeta']});await a.click({button:'right'});
 await expect(page.getByRole('menuitem',{name:'局部对齐',exact:true})).toBeEnabled();
 await expect(page.getByRole('menuitem',{name:/词内节奏点|空拍|终止点/})).toHaveCount(0);
 await page.getByRole('menuitem',{name:'局部对齐',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'局部对齐',exact:true});await expect(dialog).toBeVisible();
 const preview=page.waitForRequest(r=>r.url().includes('/alignment-preview?'));
 await dialog.getByRole('combobox',{name:'对齐模型',exact:true}).selectOption({label:'model · torchaudio-mms-fa'});
 const requestUrl=new URL((await preview).url());expect(requestUrl.searchParams.getAll('scope_ids')).toEqual(['a','b']);
 expect(requestUrl.searchParams.getAll('scope_envelope_ids')).toEqual(['a','b']);
 await dialog.getByRole('button',{name:'取消',exact:true}).click();
 const canvas=page.locator('main [data-word-id="a"]').first();
 await canvas.dispatchEvent('contextmenu',{clientX:300,clientY:200});
 await expect(page.getByRole('menuitem',{name:'局部对齐',exact:true})).toBeEnabled();
 await expect(page.getByRole('menuitem',{name:/词内节奏点|空拍|终止点/})).toHaveCount(0);await page.keyboard.press('Escape');
 await a.click();await expect(page.getByRole('textbox',{name:'词内节奏点',exact:true})).toHaveCount(0);
 await page.getByRole('button',{name:'打轴',exact:true}).click();
 await a.click({button:'right'});
 await expect(page.getByRole('menuitem',{name:'添加词内节奏点',exact:true})).toBeVisible();
 await expect(page.getByRole('menuitem',{name:'开启终止点',exact:true})).toBeVisible();
 await page.getByRole('menuitem',{name:'添加词内节奏点',exact:true}).click();
 await expect(page.getByRole('textbox',{name:'词内节奏点',exact:true})).toHaveValue('1');
 await page.getByRole('button',{name:'编辑',exact:true}).click();
 await a.click({button:'right'});await expect(page.getByRole('menuitem',{name:/词内节奏点|空拍|终止点/})).toHaveCount(0);
});


test('local failure retries its selection and leaves the skipped global entry disabled',async({page})=>{
 const pid='music-packaging';let params:any=null;
 await page.route('**/api/v1/capabilities',route=>route.fulfill({json:{schema_version:'studio-capabilities-v1',items:[{id:'job.alignment',enabled:true,reason:null}]}}));
 const job=()=>({id:'local-failed',project_id:pid,kind:'alignment',status:'failed',request:params,result_available:false,error:{message:'局部对齐失败',code:'alignment_failed'},acknowledged_state:null});
 await page.route(`**/api/v1/projects/${pid}/jobs`,route=>route.fulfill({json:{schema_version:'studio-job-list-v1',items:params?[job()]:[]}}));
 await page.route(`**/api/v1/projects/${pid}/jobs/alignment`,route=>{params=route.request().postDataJSON().params;return route.fulfill({status:202,json:job()});});
 await page.goto(`/projects/${pid}/edit`);
 await page.locator('[data-outline-drag]').first().click({button:'right'});await page.getByRole('menuitem',{name:'局部对齐',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'局部对齐',exact:true});
 await dialog.getByRole('combobox',{name:'对齐模型',exact:true}).selectOption({label:'model · torchaudio-mms-fa'});
 await dialog.getByRole('button',{name:'开始对齐',exact:true}).click();
 await page.getByRole('button',{name:'重试自动对齐',exact:true}).click();
 await expect(dialog).toBeVisible();
 const preview=page.waitForRequest(r=>r.url().includes('/alignment-preview?'));
 await dialog.getByRole('combobox',{name:'对齐模型',exact:true}).selectOption({label:'model · torchaudio-mms-fa'});
 const requestUrl=new URL((await preview).url());expect(requestUrl.searchParams.getAll('scope_ids')).toEqual(['a','b']);
 expect(requestUrl.searchParams.getAll('scope_envelope_ids')).toEqual(['selected']);
 await dialog.getByRole('button',{name:'取消',exact:true}).click();
 await page.getByRole('button',{name:'音频处理',exact:true}).click();
 await expect(page.getByRole('button',{name:'自动对齐',exact:true})).toBeDisabled();
});


test('row-only timing opens local alignment and previews its row envelope',async({page})=>{
 const url='/api/v1/projects/music-packaging/document';
 const before=await(await page.request.get(url)).json();
 before.document.lyrics.draftTtml=before.document.lyrics.draftTtml.replace(/(<span[^>]*studio:id="[ab]")[^>]*>/g,'$1 studio:null="begin end">');
 expect((await page.request.put(url,{headers:{origin:'http://127.0.0.1:5175','if-match':before.revision},data:before})).ok()).toBeTruthy();
 await page.route('**/api/v1/capabilities',route=>route.fulfill({json:{schema_version:'studio-capabilities-v1',items:[{id:'job.alignment',enabled:true,reason:null}]}}));
 await page.goto('/projects/music-packaging/edit');
 await page.locator('[data-outline-drag]').first().click({button:'right'});
 await expect(page.getByRole('menuitem',{name:'局部对齐',exact:true})).toBeEnabled();
 await page.getByRole('menuitem',{name:'局部对齐',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'局部对齐',exact:true});
 const response=page.waitForResponse(r=>r.url().includes('/alignment-preview?'));
 await dialog.getByRole('combobox',{name:'对齐模型',exact:true}).selectOption({label:'model · torchaudio-mms-fa'});
 const preview=await response;expect(preview.ok()).toBeTruthy();
 expect(new URL(preview.url()).searchParams.getAll('scope_envelope_ids')).toEqual(['selected']);
 await expect(dialog.getByRole('button',{name:'开始对齐',exact:true})).toBeEnabled();
});


test('single-word row uses its valid envelope for local alignment',async({page})=>{
 const url='/api/v1/projects/music-packaging/document';
 const before=await(await page.request.get(url)).json();
 before.document.lyrics.draftTtml=before.document.lyrics.draftTtml.replace(/<span studio:id="b"[^>]*>b<\/span>/,'').replace('>a</span>','>Attack</span>');
 expect((await page.request.put(url,{headers:{origin:'http://127.0.0.1:5175','if-match':before.revision},data:before})).ok()).toBeTruthy();
 await page.route('**/api/v1/capabilities',route=>route.fulfill({json:{schema_version:'studio-capabilities-v1',items:[{id:'job.alignment',enabled:true,reason:null}]}}));
 await page.goto('/projects/music-packaging/edit');
 await page.locator('[data-outline-drag]').first().click({button:'right'});
 const action=page.getByRole('menuitem',{name:'局部对齐',exact:true});await expect(action).toBeEnabled();await action.click();
 const dialog=page.getByRole('dialog',{name:'局部对齐',exact:true});
 const response=page.waitForResponse(r=>r.url().includes('/alignment-preview?'));
 await dialog.getByRole('combobox',{name:'对齐模型',exact:true}).selectOption({label:'model · torchaudio-mms-fa'});
 const preview=await response;expect(preview.ok()).toBeTruthy();
 expect(new URL(preview.url()).searchParams.getAll('scope_ids')).toEqual(['a']);
 await expect(dialog.getByRole('button',{name:'开始对齐',exact:true})).toBeEnabled();
});
