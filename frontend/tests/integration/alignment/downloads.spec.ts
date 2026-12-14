import {test,expect} from '@playwright/test';
import type {ModelDownloadCatalog,ModelDownloadTask} from '../../../src/adapters/http/model-downloads';

function catalog():ModelDownloadCatalog {
  const pkg=(id:string,name:string,category:ModelDownloadTask['category'],directory:string,status:'missing'|'installed'='missing',version='2.0')=>({id,name,category,directory,status,version,reason:null,size:1048576,unpacked_size:2097152,url:'https://example.test/model.zip',source:'fixture',license:'fixture'});
  return {can_install:true,reason:null,default_package_ids:['karatimer-romajiasr','karatimer-nest','nextfire'],recommended_pitch_package_id:'game-small',tasks:[],groups:[
    {id:'alignment',editable:true,directory:'/custom/很长的模型目录/with spaces/歌词对齐',target_directory:'/models',busy:false,packages:[pkg('karatimer-romajiasr','Karatimer RomajiASR','alignment','Karatimer-RomajiASR-v2.2.1','missing','2.2.1'),pkg('karatimer-nest','Karatimer NEST','alignment','Karatimer-NEST-v2.2.1','missing','2.2.1'),pkg('nextfire','NextFire','alignment','NextFire','installed'),pkg('mms-fa','MMS_FA','alignment','MMS_FA')]},
    {id:'vocal',editable:true,directory:'/vocals',target_directory:'/vocals',busy:false,packages:[{...pkg('demucs','Demucs','vocal','demucs','installed'),bundled:true,size:0},pkg('bs-karaoke','BS Karaoke','vocal','bs-karaoke')]},
    {id:'pitch',editable:true,directory:'/pitch',target_directory:'/pitch',busy:false,packages:['small','medium','large'].map(size=>pkg('game-'+size,'GAME 1.0 '+size,'pitch','GAME-1.0-'+size,'missing','1.0.0'))},
  ]};
}

test('downloads work from project list, preserve tasks across closing, and return focus to resource entry',async({page})=>{
  const state=catalog();const submitted:string[][]=[];
  await page.route('**/api/v1/model-downloads',async route=>{
    if(route.request().method()==='POST'){
      const ids=route.request().postDataJSON().package_ids as string[];submitted.push(ids);
      for(const id of ids){
        const group=state.groups.find(g=>g.packages.some(p=>p.id===id))!;group.busy=true;
        state.tasks.push({id:'task-'+id,package_id:id,category:group.id as ModelDownloadTask['category'],directory:group.target_directory,status:'downloading',received_bytes:524288,total_bytes:1048576,can_cancel:true,retryable:false,error:null});
      }
      return route.fulfill({json:{items:ids.map(id=>({package_id:id,status:'queued',task_id:'task-'+id}))}});
    }
    await route.fulfill({json:state});
  });
  await page.route('**/api/v1/model-downloads/*/cancel',async route=>{
    const id=route.request().url().split('/').at(-2)!;
    const task=state.tasks.find(t=>t.id===id)!;task.status='cancelled';task.can_cancel=false;
    await route.fulfill({json:task});
  });
  await page.goto('/projects');
  const before=(await (await page.request.get('/api/v1/settings')).json()).values['studio:pitch-model'];
  await page.locator('[data-settings-button]').click();
  await page.getByRole('button',{name:'模型与资源',exact:true}).click();
  await page.locator('[data-model-download-category="alignment"]').click();
  const dialog=page.getByRole('dialog',{name:'设置',exact:true});
  await expect(dialog.getByRole('heading',{name:'对齐模型管理',exact:true})).toBeFocused();
  await expect(dialog.getByText('/custom/很长的模型目录/with spaces/歌词对齐',{exact:true})).toBeVisible();
  const batch=dialog.getByRole('button',{name:'下载缺少的日语模型',exact:true});
  await expect(dialog.getByText('待下载 2 个，共 2.0 MB',{exact:false})).toBeVisible();
  await batch.click();
  await expect.poll(()=>submitted).toEqual([['karatimer-romajiasr','karatimer-nest']]);
  await expect(batch).toBeDisabled();
  await expect(dialog.getByRole('progressbar',{name:'Karatimer RomajiASR 下载进度'})).toBeVisible();
  await dialog.getByRole('button',{name:'取消下载 Karatimer NEST',exact:true}).click();
  await expect(dialog.getByText('已取消',{exact:true})).toBeVisible();
  await dialog.getByRole('button',{name:'返回模型与资源',exact:true}).click();
  await expect(page.locator('[data-model-download-category="alignment"]')).toBeFocused();
  await page.locator('[data-model-download-category="alignment"]').click();
  await dialog.getByRole('button',{name:'关闭设置',exact:true}).click();
  state.tasks[0].status='completed';state.tasks[0].can_cancel=false;
  state.groups[0].busy=false;state.groups[0].packages[0].status='installed';
  await page.locator('[data-settings-button]').click();
  await page.getByRole('button',{name:'模型下载',exact:true}).click();
  const card=dialog.getByText('Karatimer RomajiASR',{exact:true}).locator('..').locator('..');
  await expect(card.getByText('已安装',{exact:true})).toBeVisible();
  expect(submitted).toHaveLength(1);
  await dialog.getByRole('button',{name:'下载 GAME 1.0 medium',exact:true}).click();
  await expect.poll(()=>submitted.at(-1)).toEqual(['game-medium']);
  const task=state.tasks.at(-1)!;task.status='failed';task.can_cancel=false;task.retryable=true;task.error={code:'network_error',message:'网络连接中断，请重试'};state.groups[2].busy=false;
  await expect(dialog.getByText('网络连接中断，请重试',{exact:true})).toBeVisible();
  await expect(dialog.getByRole('button',{name:'重新下载 GAME 1.0 medium'})).toBeEnabled();
  await expect(dialog.getByText('推荐',{exact:true})).toHaveAttribute('title','适合当前计算设备');
  await dialog.getByRole('button',{name:'返回模型与资源',exact:true}).click();
  await expect(page.getByRole('button',{name:'模型与资源',exact:true})).toBeFocused();
  const after=(await (await page.request.get('/api/v1/settings')).json()).values['studio:pitch-model'];
  expect(after).toEqual(before);
});

test('read-only download page exposes a reason, hides server directory paths, and disables installation',async({page})=>{
  const state=catalog();state.can_install=false;state.reason='由部署管理模型目录';
  for(const group of state.groups){group.editable=false;group.directory='';group.target_directory='';}
  await page.route('**/api/v1/model-downloads',route=>route.fulfill({json:state}));
  await page.goto('/projects/media-offset/edit');
  await page.locator('[data-settings-button]').click();
  await page.getByRole('button',{name:'模型下载',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'设置',exact:true});
  await expect(dialog.getByText('由部署管理模型目录',{exact:true})).toBeVisible();
  await expect(dialog.getByText('模型总目录由服务端部署配置管理。',{exact:true}).first()).toBeVisible();
  await expect(dialog.getByRole('button',{name:'复制目录路径'})).toHaveCount(0);
  await expect(dialog.getByRole('button',{name:'目录设置'})).toHaveCount(0);
  await expect(dialog.getByRole('button',{name:'下载 Karatimer RomajiASR',exact:true})).toBeDisabled();
  await expect(dialog.getByRole('button',{name:'下载缺少的日语模型',exact:true})).toBeDisabled();
});
