import {expect, test, type Page} from '@playwright/test';

async function setupLibrary(page: Page) {
  await page.evaluate(async () => {
    const adapter = '/src/adapters/preferences.ts';
    const original = window.fetch;
    let state = {version:1,revision:0,library_id:'f'.repeat(32),values:{} as Record<string,string>};
    const control = window as Window & {preferenceStatus?: number};
    control.preferenceStatus = 422;
    window.fetch = async (input, init) => {
      if (String(input) === '/api/v1/settings') {
        if (init?.method === 'PATCH') {
          const status = control.preferenceStatus ?? 200;
          if (status !== 200) return Response.json({detail:'标点权重必须为非负有限数值'}, {status});
          state = {...state, revision:state.revision+1, values:{...state.values,...JSON.parse(init.body as string).changes}};
        }
        return Response.json(state);
      }
      return original(input, init);
    };
    await (await import(adapter)).loadPreferences();
  });
}
async function save(page: Page, status: number, value: string) {
  await page.evaluate(async ({status, value}) => {
    (window as Window & {preferenceStatus?: number}).preferenceStatus = status;
    const adapter = '/src/adapters/preferences.ts';
    await (await import(adapter)).savePreference('studio:quick-split',value).catch(()=>undefined);
  }, {status,value});
}

test('settings claim preference failures and main tray resumes after closing, clearing on success', async ({page}) => {
  await page.goto('/projects/sample-project/edit');
  await page.locator('[data-settings-button]').click();
  await setupLibrary(page);
  const dialog = page.getByRole('dialog',{name:'设置',exact:true});
  await dialog.getByRole('button',{name:'编辑',exact:true}).click();
  await dialog.getByRole('switch',{name:'按日语音拍合并小假名'}).click();
  await expect(dialog.locator('[data-dialog-feedback]').getByRole('alert')).toHaveText('标点权重必须为非负有限数值');
  await expect(page.locator('[data-floating-tray]')).toHaveCount(0);
  await save(page,200,'{}');
  await expect(dialog.locator('[data-dialog-feedback]')).toHaveCount(0);
  await save(page,422,'{"splitCjk":false}');
  await expect(dialog.locator('[data-dialog-feedback]')).toBeVisible();
  await dialog.getByRole('button',{name:'关闭设置',exact:true}).focus();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('[data-floating-tray]')).toHaveCount(0);

  await save(page,422,'{"splitCjk":false}');
  const tray=page.locator('[data-floating-tray]');
  await expect(tray.getByRole('alert')).toHaveText('标点权重必须为非负有限数值');
  await expect(tray.getByRole('button',{name:'刷新偏好'})).toHaveCount(0);
  await tray.getByRole('button',{name:'关闭提示'}).focus();
  await page.keyboard.press('Enter');
  await expect(tray).toHaveCount(0);
  await save(page,503,'{"splitCjk":false}');
  await expect(tray.getByRole('alert')).toContainText('偏好保存失败');
  await expect(tray.getByRole('button',{name:'刷新偏好'})).toHaveCount(0);
  await save(page,200,'{"splitCjk":false}');
  await expect(tray).toHaveCount(0);
});

test('refresh is offered for conflicts and language initialization failures', async ({page}) => {
  await page.goto('/projects/sample-project/edit');
  await expect(page.locator('[data-settings-button]')).toBeVisible();
  await setupLibrary(page);
  await save(page,409,'{}');
  const tray=page.locator('[data-floating-tray]');
  await expect(tray.getByRole('alert')).toContainText('偏好发生冲突');
  await expect(tray.getByRole('button',{name:'刷新偏好'})).toBeVisible();
  await save(page,200,'{}');
  await expect(tray).toHaveCount(0);
  await page.evaluate(async () => {
    const adapter = '/src/adapters/preferences.ts';
    (await import(adapter)).reportPreferenceError(new Error('language initialization'),true);
  });
  await expect(tray.getByRole('alert')).toContainText('语言');
  await expect(tray.getByRole('button',{name:'刷新偏好'})).toBeVisible();
});
