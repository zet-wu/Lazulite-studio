import { expect, test } from '@playwright/test';

test('R1: vocal offset dialog errors stay pinned in dialog top feedback bar and closed-dialog errors go to FloatingTray', async ({ page }) => {
  await page.goto('/projects/sample-project/edit');
  await page.getByRole('button', { name: '音频处理', exact: true }).click();
  await page.evaluate(async () => {
    const browser = '/src/mocks/browser.ts';
    const msw = '/node_modules/.vite/deps/msw.js';
    const { worker } = await import(browser);
    const { http, HttpResponse } = await import(msw);
    let offsetCalls = 0;
    worker.use(
      http.post('/api/v1/uploads', () =>
        HttpResponse.json({
          schema_version: 'studio-asset-v1',
          id: 'a'.repeat(32),
          filename: 'external.wav',
          content_type: 'audio/wav',
          size_bytes: 100,
          duration_ms: 120000,
          source_duration_ms: 120000,
          status: 'ready',
          asset_hash: 'upload',
          source_start_ms: 0,
          proxy_offset_ms: 0,
        }),
      ),
      http.post('/api/v1/projects/:pid/vocal-offset', () => {
        offsetCalls += 1;
        if (offsetCalls === 1) return HttpResponse.json({ offset_ms: null });
        return HttpResponse.json({ code: 'offset_failed', message: '计算偏移服务异常', request_id: 'r1', retryable: true }, { status: 500 });
      }),
      http.post('/api/v1/projects/:pid/jobs/vocal', () =>
        HttpResponse.json({ code: 'apply_failed', message: '提交人声任务失败', request_id: 'r2', retryable: true }, { status: 500 }),
      ),
      http.delete('/api/v1/uploads/:id', () =>
        HttpResponse.json({ code: 'discard_failed', message: '清理临时人声失败', request_id: 'r3', retryable: true }, { status: 500 }),
      ),
    );
  });

  await page.locator('[data-top-menu=audio-replace] > summary').click();
  const trigger = page.getByRole('button', { name: '上传人声', exact: true });
  const chooser = page.waitForEvent('filechooser');
  await trigger.click();
  await (await chooser).setFiles({ name: 'external.wav', mimeType: 'audio/wav', buffer: Buffer.from('fixture') });

  const dialog = page.getByRole('dialog', { name: '人声偏移' });
  await expect(dialog).toBeVisible();

  // 1) offset_ms === null -> pinned in dialog top feedback bar, not in FloatingTray
  await dialog.getByRole('button', { name: '自动计算偏移' }).click();
  const feedback = dialog.locator('[data-dialog-feedback]');
  await expect(feedback).toBeVisible();
  await expect(feedback.getByRole('alert')).toContainText('无法确定统一偏移');
  await expect(page.getByRole('complementary', { name: '消息与处理队列' })).toHaveCount(0);

  // Confirm feedback bar is directly below header and above body, and dismissible via keyboard
  const feedbackBox = (await feedback.boundingBox())!;
  const bodyBox = (await dialog.locator('[data-dialog-body]').boundingBox())!;
  expect(feedbackBox.y + feedbackBox.height).toBeLessThanOrEqual(bodyBox.y + 1);
  const dismissButton = feedback.getByRole('button', { name: '关闭提示' });
  await dismissButton.focus();
  await page.keyboard.press('Enter');
  await expect(feedback).toHaveCount(0);

  // 2) calculation request failure -> pinned in dialog, cleared when editing offset
  await dialog.getByRole('button', { name: '自动计算偏移' }).click();
  await expect(feedback.getByRole('alert')).toContainText('计算偏移服务异常');
  await dialog.getByRole('spinbutton', { name: '偏移（ms）' }).fill('120');
  await expect(feedback).toHaveCount(0);

  // 3) apply failure -> pinned in dialog, dialog stays open
  await dialog.getByRole('button', { name: '应用', exact: true }).click();
  await expect(feedback.getByRole('alert')).toContainText('提交人声任务失败');
  await expect(dialog).toBeVisible();

  // 4) closing dialog triggers discardUpload failure -> routed to FloatingTray
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('complementary', { name: '消息与处理队列' }).getByRole('alert')).toContainText('清理临时人声失败');
});

test('unified 4-layer z-index tokens, CreateProject dialog, Select Escape priority, and light/dark feedback', async ({ page }) => {
  await page.goto('/projects');

  // Verify 4-layer CSS tokens on :root
  const tokens = await page.evaluate(() => {
    const s = getComputedStyle(document.documentElement);
    return {
      menu: s.getPropertyValue('--z-menu').trim(),
      chrome: s.getPropertyValue('--z-chrome').trim(),
      tray: s.getPropertyValue('--z-tray').trim(),
      drag: s.getPropertyValue('--z-drag').trim(),
      dialog: s.getPropertyValue('--z-dialog').trim(),
      contextMenu: s.getPropertyValue('--z-context-menu').trim(),
      popover: s.getPropertyValue('--z-popover').trim(),
      tooltip: s.getPropertyValue('--z-tooltip').trim(),
    };
  });
  expect(tokens).toEqual({
    menu: '20',
    chrome: '30',
    tray: '40',
    drag: '90',
    dialog: '100',
    contextMenu: '200',
    popover: '250',
    tooltip: '300',
  });

  // CreateProject uses SettingsDialog (no native <dialog>), focuses name input, shows top feedback bar
  const createBtn = page.getByRole('button', { name: '新建项目' });
  await createBtn.click();
  await expect(page.locator('dialog')).toHaveCount(0);
  const createDialog = page.getByRole('dialog', { name: '新建项目' });
  await expect(createDialog).toBeVisible();
  await expect(createDialog.getByRole('textbox', { name: '项目名称' })).toBeFocused();
  await createDialog.getByRole('button', { name: '创建项目' }).click();
  await expect(createDialog.locator('[data-dialog-feedback]').getByRole('alert')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(createDialog).toHaveCount(0);
  await expect(createBtn).toBeFocused();

  // Select popover floats above SettingsDialog and Escape closes popover without closing dialog
  await page.goto('/projects/sample-project/edit');
  await page.locator('[data-settings-button]').click();
  const settingsDialog = page.getByRole('dialog', { name: '设置' });
  await expect(settingsDialog).toBeVisible();
  const themeSelect = settingsDialog.getByRole('combobox', { name: '主题' });
  await themeSelect.click();
  const listbox = page.getByRole('listbox');
  await expect(listbox).toBeVisible();
  const zOrder = await page.evaluate(() => {
    const dialogBackdrop = document.querySelector('[role="dialog"]')?.parentElement;
    const selectList = document.querySelector('.studio-select-list');
    return {
      dialog: Number(getComputedStyle(dialogBackdrop!).zIndex),
      popover: Number(getComputedStyle(selectList!).zIndex),
    };
  });
  expect(zOrder.popover).toBeGreaterThan(zOrder.dialog);
  await page.keyboard.press('Escape');
  await expect(listbox).toHaveCount(0);
  await expect(settingsDialog).toBeVisible();

  // Switch to dark theme and confirm data-theme updates cleanly
  await themeSelect.selectOption('dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.keyboard.press('Escape');
  await expect(settingsDialog).toHaveCount(0);
});

test('long-content dialog keeps top feedback bar pinned in viewport after scrolling body', async ({ page }) => {
  await page.addInitScript(() => {
    const original = window.fetch;
    window.fetch = async (input, init) => {
      if (String(input).endsWith('/reading/analyze')) {
        return new Response(JSON.stringify({ message: '注音服务暂时不可用' }), { status: 503 });
      }
      return original(input, init);
    };
  });
  await page.goto('/projects/sample-project/edit?scenario=no-music');
  await page.locator('[data-outline-drag]').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: '智能日文注音', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '智能日文注音', exact: true });
  await expect(dialog).toBeVisible();
  const feedback = dialog.locator('[data-dialog-feedback]');
  await expect(feedback.getByRole('alert')).toContainText('注音服务暂时不可用');
  await dialog.locator('[data-dialog-body]').evaluate(el => { el.scrollTop = el.scrollHeight; });
  const box = (await feedback.boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
});

test('R22 review fixes: 401 link focus return, post-cancel cleanup tray, and long-error height constraint', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/projects');
  const longDetail = '详细报错信息'.repeat(600);
  await page.evaluate(async (detail) => {
    const browser = '/src/mocks/browser.ts';
    const msw = '/node_modules/.vite/deps/msw.js';
    const { worker } = await import(browser);
    const { http, HttpResponse } = await import(msw);
    let createCalls = 0;
    worker.use(
      http.post('/api/v1/uploads', () =>
        HttpResponse.json({
          schema_version: 'studio-asset-v1',
          id: 'b'.repeat(32),
          filename: 'song.wav',
          content_type: 'audio/wav',
          size_bytes: 100,
          duration_ms: 120000,
          source_duration_ms: 120000,
          status: 'ready',
          asset_hash: 'upload',
          source_start_ms: 0,
          proxy_offset_ms: 0,
        }),
      ),
      http.post('/api/v1/projects', () => {
        createCalls += 1;
        if (createCalls === 1) {
          return HttpResponse.json({ code: 'unauthorized', message: 'Unauthorized', request_id: 'r401', retryable: false }, { status: 401 });
        }
        return HttpResponse.json({ code: 'internal', message: detail, request_id: 'r500', retryable: true }, { status: 500 });
      }),
      http.delete('/api/v1/uploads/:id', () =>
        HttpResponse.json({ code: 'discard_failed', message: '清理未提交音频失败', request_id: 'rdel', retryable: true }, { status: 500 }),
      ),
    );
  }, longDetail);

  // R22-1: 401 with login link -> dismiss via keyboard -> focus stays inside dialog -> Escape closes dialog
  await page.getByRole('button', { name: '新建项目' }).click();
  let dialog = page.getByRole('dialog', { name: '新建项目' });
  await dialog.getByRole('textbox', { name: '项目名称' }).fill('Focus Check');
  await dialog.getByRole('button', { name: '创建项目' }).click();
  await expect(dialog.getByRole('link', { name: '重新登录' })).toBeVisible();
  const dismissBtn = dialog.locator('[data-dialog-feedback]').getByRole('button', { name: '关闭提示' });
  await dismissBtn.focus();
  await page.keyboard.press('Enter');
  await expect(dialog.locator('[data-dialog-feedback]')).toHaveCount(0);
  const activeInDialog = await page.evaluate(() => {
    const dlg = document.querySelector('[role="dialog"]');
    return Boolean(dlg && document.activeElement && dlg.contains(document.activeElement) && document.activeElement !== document.body);
  });
  expect(activeInDialog).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  // R22-4 & R22-2: long 3600-char error stays bounded with visible close & actions; cancel routes discardUpload failure to FloatingTray
  await page.getByRole('button', { name: '新建项目' }).click();
  dialog = page.getByRole('dialog', { name: '新建项目' });
  await dialog.locator('input[type="file"]').setInputFiles({ name: 'song.wav', mimeType: 'audio/wav', buffer: Buffer.from('fixture') });
  await dialog.getByRole('button', { name: '上传并创建' }).click();
  const feedback = dialog.locator('[data-dialog-feedback]');
  await expect(feedback.getByRole('alert')).toContainText('详细报错信息');
  const layout = await page.evaluate(() => {
    const dlg = document.querySelector('[role="dialog"]')!.getBoundingClientRect();
    const fb = document.querySelector('[data-dialog-feedback]')!.getBoundingClientRect();
    const closeBtn = document.querySelector('[data-dialog-feedback] button[aria-label="关闭提示"]')!.getBoundingClientRect();
    const actions = document.querySelector('[data-dialog-actions]')!.getBoundingClientRect();
    return {
      dialogHeight: dlg.height,
      feedbackHeight: fb.height,
      closeVisible: closeBtn.top >= 0 && closeBtn.bottom <= window.innerHeight,
      actionsVisible: actions.top >= 0 && actions.bottom <= window.innerHeight && actions.bottom <= dlg.bottom + 1,
    };
  });
  expect(layout.feedbackHeight).toBeLessThanOrEqual(260);
  expect(layout.closeVisible).toBe(true);
  expect(layout.actionsVisible).toBe(true);

  // Cancel triggers discardUpload 500 -> routed to FloatingTray
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('complementary', { name: '消息与处理队列' }).getByRole('alert')).toContainText('清理未提交音频失败');
});
