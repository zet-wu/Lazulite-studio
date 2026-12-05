import { expect,test } from '@playwright/test';
test('local device preferences persist and a failed write can be retried',async({page})=>{
 await page.route('**/api/v1/session',async route=>{const response=await route.fetch();await route.fulfill({json:{...await response.json(),mode:'local'}});});
 await page.route('**/api/v1/runtime',route=>route.fulfill({json:{target:'windows-x64-cuda'}}));
 await page.goto('/projects/music-packaging/edit');
 const open=async()=>{await page.locator('[data-settings-button]').click();await page.getByRole('button',{name:'计算与分析'}).click();};
 await open();const vocal=page.getByRole('switch',{name:'启用 GPU 加速'});await expect(vocal).toBeChecked();
 let fail=true;
 await page.route('**/api/v1/settings',route=>route.request().method()==='PATCH'&&fail?route.fulfill({status:500,json:{message:'测试保存失败'}}):route.continue());
 await vocal.click();await expect(page.getByRole('dialog').getByRole('alert').filter({hasText:'偏好保存失败'})).toBeVisible();await expect(vocal).toBeChecked();
 fail=false;await vocal.click();await expect(vocal).not.toBeChecked();
 await expect.poll(async()=>(await(await page.request.get('/api/v1/settings')).json()).values['device.compute']).toBe('cpu');
 await page.getByRole('button',{name:'关闭设置'}).click();await expect(page.locator('[data-settings-button]')).toBeFocused();
 await page.reload();await open();await expect(page.getByRole('switch',{name:'启用 GPU 加速'})).not.toBeChecked();
 await page.getByRole('switch',{name:'启用 GPU 加速'}).click();await expect(page.getByRole('switch',{name:'启用 GPU 加速'})).toBeChecked();
});
