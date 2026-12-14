import {test,expect} from '@playwright/test';

test('models remain explicitly selected and stale input previews cannot enable start',async({page})=>{
  await page.route('**/api/v1/capabilities',r=>r.fulfill({json:{schema_version:'studio-capabilities-v1',items:[{id:'job.alignment',enabled:true,reason:null}]}}));
  let items=[{id:'one',name:'MMS_FA',type:'torchaudio-mms-fa',status:'ready'}];
  await page.route('**/api/v1/alignment-models?*',r=>r.fulfill({json:{directory:'/models',editable:false,default_fusion_model_ids:[],items,error:null}}));
  let release:()=>void=()=>{};
  let delayed=false;
  await page.route('**/alignment-preview?*',async r=>{
    const url=new URL(r.request().url());
    if(url.searchParams.get('strip_tone_digits')==='true'){delayed=true;await new Promise<void>(resolve=>{release=resolve;});}
    await r.fulfill({json:{model_preview:'snapshot',line_count:1,skipped_count:0,unknown_count:0,hint_count:0,emitting_count:url.searchParams.get('normalize_input')==='true'?1:0,inputs:[],unknown_objects:[]}});
  });
  await page.goto('/projects/media-offset/edit');
  await page.getByRole('button',{name:'音频处理',exact:true}).click();
  await page.getByRole('button',{name:'自动对齐',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'自动对齐',exact:true}),start=dialog.getByRole('button',{name:'开始对齐'});
  await expect(start).toBeDisabled();
  await dialog.getByRole('combobox',{name:'对齐模型',exact:true}).press('Enter');
  await dialog.getByRole('listbox').getByRole('option',{name:'MMS_FA',exact:true}).click();
  await expect(start).toBeEnabled();
  await dialog.getByRole('switch',{name:'去除调号数字',exact:true}).check();
  await expect.poll(()=>delayed).toBe(true);await expect(start).toBeDisabled();
  await dialog.getByRole('switch',{name:'去除调号数字',exact:true}).uncheck();
  await dialog.getByRole('switch',{name:'自动转换读音',exact:true}).uncheck();
  await expect(start).toBeDisabled();
  const stale=page.waitForResponse(response=>response.url().includes('strip_tone_digits=true'));release();await stale;
  await page.waitForTimeout(100);
  await expect(start).toBeDisabled();
  await dialog.getByRole('button',{name:'取消',exact:true}).click();
  await page.locator('[data-settings-button]').click();
  await page.getByRole('button',{name:'模型与资源',exact:true}).click();
  items=[];
  await page.getByRole('heading',{name:'对齐模型管理'}).locator('..').getByRole('button',{name:'刷新模型列表'}).click();
  await expect(page.getByText('没有可用模型，请配置目录并刷新。')).toBeVisible();
  await page.getByRole('button',{name:'关闭设置',exact:true}).click();
  await expect(page.locator('[data-settings-button]')).toBeFocused();
  await page.getByRole('button',{name:'自动对齐',exact:true}).click();
  await expect(dialog.getByRole('combobox',{name:'对齐模型',exact:true})).toHaveValue('');
  await expect(start).toBeDisabled();
});

test('settings manager is reachable without a project and refresh keeps the directory draft',async({page})=>{
  let directory='/active';const applied:(string|null)[]=[];
  const catalog=()=>({directory,editable:true,default_fusion_model_ids:[],items:[{id:null,name:'broken',type:null,status:'invalid',reason:'Missing weights'}],error:null});
  await page.route('**/api/v1/alignment-models?*',r=>r.fulfill({json:catalog()}));
  await page.route('**/api/v1/alignment-models/directory',async r=>{
    applied.push(r.request().postDataJSON().path);directory=applied.at(-1)??'/default';await r.fulfill({json:catalog()});
  });
  await page.goto('/projects');
  await page.locator('[data-settings-button]').click();
  await page.getByRole('button',{name:'模型与资源',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'设置'}),input=dialog.getByRole('textbox');
  await expect(input).toHaveValue('/active');await input.fill('/draft');
  await dialog.getByRole('button',{name:'刷新模型列表'}).last().click();
  await expect(dialog.getByRole('button',{name:'刷新模型列表'}).last()).toBeEnabled();
  await expect(input).toHaveValue('/draft');expect(applied).toEqual([]);
  await expect(dialog.getByText('Missing weights')).toBeVisible();
  await expect(dialog.getByText('没有可用模型，请配置目录并刷新。')).toBeVisible();
  await dialog.getByRole('button',{name:'应用目录',exact:true}).click();
  await expect(dialog.getByRole('button',{name:'应用目录',exact:true})).toBeEnabled();
  expect(applied).toEqual(['/draft']);
});

test('persistent defaults resolve a new model ID while task edits stay temporary',async({page})=>{
 await page.route('**/api/v1/capabilities',r=>r.fulfill({json:{schema_version:'studio-capabilities-v1',items:[{id:'job.alignment',enabled:true,reason:null}]}}));
 let id='first';let available=true;
 await page.route('**/api/v1/alignment-models?*',r=>r.fulfill({json:{directory:'/portable/models',editable:false,default_fusion_model_ids:[],items:available?[{id,name:'MMS_FA',type:'torchaudio-mms-fa',status:'ready'}]:[],error:null}}));
 await page.route('**/alignment-preview?*',r=>r.fulfill({json:{model_preview:'snapshot',line_count:1,skipped_count:0,unknown_count:0,hint_count:0,emitting_count:1}}));
 await page.goto('/projects/media-offset/edit');
 await page.locator('[data-settings-button]').click();await page.getByRole('button',{name:'计算与分析',exact:true}).click();
 await page.getByLabel('默认对齐模型',{exact:true}).selectOption('first');
 await page.getByLabel('行内空隙阈值').fill('157');await page.getByLabel('行内空隙阈值').blur();
 await page.getByRole('switch',{name:'将短于阈值的行内空隙并入前词',exact:true}).check();await page.keyboard.press('Escape');
 id='restarted';await page.reload();await page.getByRole('button',{name:'音频处理',exact:true}).click();
 const open=()=>page.getByRole('button',{name:'自动对齐',exact:true}).click();await open();
 const dialog=page.getByRole('dialog',{name:'自动对齐',exact:true});
 await expect(dialog.getByRole('combobox',{name:'对齐模型',exact:true})).toHaveValue('restarted');
 await expect(dialog.getByLabel('行内空隙阈值')).toHaveValue('157');
 await dialog.getByLabel('行内空隙阈值').fill('89');await dialog.getByRole('button',{name:'取消',exact:true}).click();
 await open();await expect(dialog.getByLabel('行内空隙阈值')).toHaveValue('157');await dialog.getByRole('button',{name:'取消',exact:true}).click();
 available=false;await open();await expect(dialog.getByText('默认模型不可用，请选择模型')).toBeVisible();await expect(dialog.getByRole('button',{name:'开始对齐'})).toBeDisabled();
});

test('model capabilities control smart extension and the keyboard-accessible tone restriction', async ({ page }) => {
  await page.route('**/api/v1/capabilities', route => route.fulfill({ json: {
    schema_version: 'studio-capabilities-v1', items: [{ id: 'job.alignment', enabled: true, reason: null }],
  } }));
  await page.route('**/api/v1/alignment-models?*', route => route.fulfill({ json: {
    directory: '/models', source: 'environment', editable: false, error: null, default_fusion_model_ids:[],
    items: [
      { id: 'next', name: 'NextFire', type: 'wav2vec2-ctc', status: 'ready', input_unit: 'char', supports_tone_digits: true, recommended_smart_extend: false },
      { id: 'mms', name: 'MMS_FA', type: 'torchaudio-mms-fa', status: 'ready', input_unit: 'char', supports_tone_digits: true, recommended_smart_extend: true },
      { id: 'romaji', name: 'RomajiASR', type: 'hubert-mora-ctc', status: 'ready', input_unit: 'mora_token', supports_tone_digits: false, recommended_smart_extend: true },
    ],
  } }));
  await page.route('**/alignment-preview?*', route => route.fulfill({ json: {
    model_preview: 'snapshot', line_count: 1, skipped_count: 0, unknown_count: 0, hint_count: 0, emitting_count: 1,
  } }));
  await page.goto('/projects/media-offset/edit');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; document.documentElement.classList.remove('dark'); });
  await page.getByRole('button', { name: '音频处理', exact: true }).click();
  await page.getByRole('button', { name: '自动对齐', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '自动对齐', exact: true });
  const model = dialog.getByRole('combobox', { name: '对齐模型', exact: true });
  const mode = dialog.getByRole('combobox', { name: '智能延长结束时间', exact: true });
  const tone = dialog.getByRole('switch', { name: '去除调号数字', exact: true });
  await model.selectOption('next');
  await expect(tone).toBeEnabled();
  await expect(mode.locator('option:checked')).toHaveText('自动（当前模型：关闭）');
  await model.selectOption('mms');
  await expect(tone).toBeEnabled();
  await expect(mode.locator('option:checked')).toHaveText('自动（当前模型：开启）');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; document.documentElement.classList.add('dark'); });
  await model.selectOption('romaji');
  await expect(tone).toBeDisabled();
  await expect(mode.locator('option:checked')).toHaveText('自动（当前模型：开启）');
  await dialog.getByRole('switch', { name: '自动转换读音', exact: true }).focus();
  await page.keyboard.press('Tab');
  const restriction = dialog.getByRole('group', { name: '去除调号数字', exact: true });
  const reason = '当前模型仅支持日语及夹杂英文读音，不使用调号数字';
  await expect(restriction).toBeFocused();
  await expect(restriction).toHaveAccessibleDescription(reason);
  await expect(page.locator('.studio-tooltip')).toHaveText(reason);
  await page.keyboard.press('Escape');
  await expect(page.locator('.studio-tooltip')).toHaveCount(0);
  await expect(restriction).toBeFocused();
  await mode.press('Enter');
  await mode.press('End');
  await mode.press('Enter');
  await expect(mode).toHaveValue('off');
});

test('fusion previews only selected ready models and requires two votes', async ({page}) => {
  await page.route('**/api/v1/capabilities',r=>r.fulfill({json:{schema_version:'studio-capabilities-v1',items:[{id:'job.alignment',enabled:true,reason:null}]}}));
  const items = ['RomajiASR','NextFire','MMS_FA'].map(name=>({id:name,name,status:'ready'}));
  await page.route('**/api/v1/alignment-models?*',r=>r.fulfill({json:{items,default_fusion_model_ids:['RomajiASR','NextFire','MMS_FA']}}));
  const previews:string[][]=[];
  await page.route('**/alignment-preview?*',async r=>{
    const query = new URL(r.request().url()).searchParams;
    if(query.get('model')==='fusion') previews.push(query.getAll('fusion_model_ids'));
    await r.fulfill({json:{model_preview:'snapshot',line_count:1,skipped_count:0,unknown_count:0,hint_count:0,emitting_count:1}});
  });
  await page.goto('/projects/media-offset/edit');
  await page.getByRole('button',{name:'音频处理',exact:true}).click();
  await page.getByRole('button',{name:'自动对齐',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'自动对齐',exact:true});
  await dialog.getByRole('combobox',{name:'对齐模型',exact:true}).press('Enter');
  await dialog.getByRole('listbox').getByRole('option',{name:'多模型融合（日语）'}).click();
  await expect.poll(()=>previews.at(-1)).toEqual(['RomajiASR','NextFire','MMS_FA']);
  await dialog.getByRole('checkbox',{name:'MMS_FA'}).uncheck();
  await expect.poll(()=>previews.at(-1)).toEqual(['RomajiASR','NextFire']);
  const start=dialog.getByRole('button',{name:'开始对齐'});
  await expect(start).toBeEnabled();
  await dialog.getByRole('checkbox',{name:'NextFire'}).uncheck();
  await expect(start).toBeDisabled();
  await dialog.getByRole('checkbox',{name:'MMS_FA'}).press('Space');
  await expect(start).toBeEnabled();
  expect(previews.at(-1)).toEqual(['RomajiASR','MMS_FA']);
});

for (const defaults of [['kara','nest','next'], ['kara','nest'], []]) {
  test(`fusion respects server defaults (${defaults.length}) and restores single-model extension`,async({page})=>{
    const items=[
      {id:'kara',name:'Karatimer RomajiASR',type:'karatimer-romajiasr',supports_smart_extend:false},
      {id:'nest',name:'Karatimer NEST',type:'karatimer-nest',supports_smart_extend:false},
      {id:'next',name:'NextFire',type:'wav2vec2-ctc',supports_smart_extend:true},
      {id:'mms',name:'MMS_FA',type:'torchaudio-mms-fa',supports_smart_extend:true},
      {id:'original',name:'local HuBERT',type:'hubert-mora-ctc',supports_smart_extend:true},
    ].filter(item=>defaults.length!==0||['mms','original'].includes(item.id)).map(item=>({...item,status:'ready'}));
    await page.route('**/api/v1/capabilities',r=>r.fulfill({json:{schema_version:'studio-capabilities-v1',items:[{id:'job.alignment',enabled:true,reason:null}]}}));
    await page.route('**/api/v1/alignment-models?*',r=>r.fulfill({json:{items,default_fusion_model_ids:defaults,directory:'/models',source:'environment',editable:false,error:null}}));
    await page.route('**/alignment-preview?*',r=>r.fulfill({json:{model_preview:'token',line_count:1,skipped_count:0,unknown_count:0,hint_count:0,emitting_count:1}}));
    await page.goto('/projects/media-offset/edit');
    await page.getByRole('button',{name:'音频处理',exact:true}).click();
    await page.getByRole('button',{name:'自动对齐',exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'自动对齐',exact:true});
    const model=dialog.getByRole('combobox',{name:'对齐模型',exact:true});
    await model.selectOption('original');
    const extension=dialog.getByRole('combobox',{name:'智能延长结束时间',exact:true});
    await extension.selectOption('off');
    await model.selectOption('fusion');
    await expect(dialog.getByRole('checkbox',{checked:true})).toHaveCount(defaults.length);
    await expect(extension).toHaveCount(0);
    if(defaults.length<2){
      await expect(dialog.getByText('请至少选择两个模型',{exact:true})).toBeVisible();
      await expect(dialog.getByRole('button',{name:'开始对齐'})).toBeDisabled();
      for(const name of ['MMS_FA','local HuBERT'])await dialog.getByRole('checkbox',{name,exact:true}).check();
    }
    await expect(dialog.getByText('请至少选择两个模型',{exact:true})).toHaveCount(0);
    await expect(dialog.getByRole('button',{name:'开始对齐'})).toBeEnabled();
    const selected=await dialog.getByRole('checkbox',{checked:true}).count();
    await model.selectOption('original');await expect(extension).toHaveValue('off');
    await model.selectOption('fusion');await expect(dialog.getByRole('checkbox',{checked:true})).toHaveCount(selected);
    if(defaults.length){await model.selectOption('kara');await expect(extension).toHaveCount(0);}
  });
}
