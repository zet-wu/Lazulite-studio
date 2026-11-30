import {expect, test, type Page, type TestInfo} from '@playwright/test';
import {readFile} from 'node:fs/promises';

async function checkpoint(page: Page, invalid = false) {
  await page.evaluate(async invalid => {
    const recoveryPath='/src/adapters/recovery/index.ts', dataPath='/src/mocks/data.ts', codecPath='/src/adapters/project-codec.ts';
    const {createRecoveryAdapter}=await import(recoveryPath);
    const {document:envelope}=await import(dataPath);
    const {parseProject}=await import(codecPath);
    const project=parseProject(envelope.document);
    project.lyrics.lines[0].words[0].text='本地草稿';
    if(invalid)project.lyrics.romanizationTracks=[{id:'roman',language:'ja-Latn',contents:[{
      id:'content',lineId:project.lyrics.lines[0].id,kind:'timed',units:[{id:'unit',text:'draft',beginMs:null,endMs:null}],
    }]}];
    await createRecoveryAdapter().save('sample-project',project,'older-revision','sample-asset');
  },invalid);
}

async function readCheckpoint(page: Page) {
  return page.evaluate(async () => {
    const recoveryPath='/src/adapters/recovery/index.ts';
    return (await import(recoveryPath)).createRecoveryAdapter().readCheckpoint('sample-project');
  });
}
async function expectRecoveryRetained(page: Page, stage: string, info: TestInfo) {
  const observations=[];
  for(let sample=0;sample<5;sample++) {
    const record=await readCheckpoint(page);
    const observed={sample,baseRevision:record?.baseRevision,sourceAssetId:record?.sourceAssetId,text:record?.project.lyrics.lines[0].words[0].text};
    observations.push(observed);
    expect(observed).toMatchObject({baseRevision:'older-revision',sourceAssetId:'sample-asset',text:'本地草稿'});
    await expect(page.locator('[data-floating-tray]').getByRole('button',{name:'恢复',exact:true})).toBeVisible();
    // Observe after startup effects and background reads, before any user decision.
    await page.waitForTimeout(150);
  }
  await info.attach(`recovery-${stage}`,{body:JSON.stringify(observations,null,2),contentType:'application/json'});
}

test('cleanup retry stays in the tray, reports failure and removes notice after successful cleanup',async({page})=>{
  await page.goto('/projects');
  await page.evaluate(async()=>{
    const browser='/src/mocks/browser.ts',msw='/node_modules/.vite/deps/msw.js',data='/src/mocks/data.ts';
    const {worker}=await import(browser),{http,HttpResponse}=await import(msw),{sampleProject}=await import(data);
    let pending=true,calls=0;
    worker.use(
      http.get('/api/v1/projects/sample-project',()=>HttpResponse.json({...sampleProject,music_cleanup_pending:pending})),
      http.post('/api/v1/projects/sample-project/music-cleanup',()=>{
        calls++;if(calls===1)return HttpResponse.json({code:'cleanup_failed',message:'清理失败，请重试',request_id:'cleanup',retryable:true},{status:500});
        pending=false;return HttpResponse.json({cleanup_pending:false});
      }),
    );
  });
  await page.getByRole('link',{name:/星の手紙/}).click();
  const tray=page.locator('[data-floating-tray]');
  await expect(tray.getByText(/旧音频/)).toBeVisible();
  await tray.getByRole('button',{name:'重试清理',exact:true}).click();
  await expect(tray.getByText(/清理失败，请重试/)).toBeVisible();
  await tray.getByRole('button',{name:'重试清理',exact:true}).click();
  await expect(tray).toHaveCount(0);
});

test('recovery discard and restore preserve conflict actions, local export and confirmed reload',async({page},info)=>{

  await page.goto('/projects');await expect(page.getByRole('link',{name:/星の手紙/})).toBeVisible();await checkpoint(page);
  await page.getByRole('link',{name:/星の手紙/}).click();
  const tray=page.locator('[data-floating-tray]');
  await expectRecoveryRetained(page,'initial',info);
  await expect(tray.getByRole('button',{name:'关闭提示'})).toHaveCount(0);
  await tray.getByRole('button',{name:'丢弃',exact:true}).click();
  await expect(tray).toHaveCount(0);
  expect(await readCheckpoint(page)).toBeNull();
  await checkpoint(page);await page.reload();
  await expectRecoveryRetained(page,'reload',info);
  await tray.getByRole('button',{name:'恢复',exact:true}).click();
  await expect(page.getByRole('textbox',{name:'词 本地草稿',exact:true})).toHaveValue('本地草稿');
  await expect(tray.getByRole('button',{name:'恢复',exact:true})).toHaveCount(0);
  const exporting=page.waitForEvent('download');
  await tray.getByRole('button',{name:'下载本地 TTML',exact:true}).click();
  const download=await exporting;expect(await readFile((await download.path())!,'utf8')).toContain('本地草稿');
  await expect(tray.getByRole('button',{name:'重新加载服务器',exact:true})).toBeVisible();
  page.once('dialog',dialog=>dialog.accept());
  await tray.getByRole('button',{name:'重新加载服务器',exact:true}).click();
  await expect(page.getByRole('textbox',{name:'词 夜の風が静かに吹く',exact:true})).toBeVisible();
  await expect(tray).toHaveCount(0);
  expect(await readCheckpoint(page)).toBeNull();
});

test('invalid local TTML reports output issue count in the tray while keeping conflict actions',async({page})=>{
  await page.goto('/projects');await expect(page.getByRole('link',{name:/星の手紙/})).toBeVisible();await checkpoint(page,true);
  await page.getByRole('link',{name:/星の手紙/}).click();
  const tray=page.locator('[data-floating-tray]');
  await tray.getByRole('button',{name:'恢复',exact:true}).click();
  await tray.getByRole('button',{name:'下载本地 TTML',exact:true}).click();
  await expect(tray.getByText(/1 项/)).toBeVisible();
  await expect(tray.getByRole('button',{name:'重新加载服务器',exact:true})).toBeVisible();
});
