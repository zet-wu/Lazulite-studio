import { expect, test, type Page } from '@playwright/test';
import { importLyrics } from '../fixtures/import-lyrics';

const xml = `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:tts="http://www.w3.org/ns/ttml#styling" xmlns:studio="urn:lazulite:studio:draft"><body>
<p xml:id="a" begin="4" end="8"><span studio:id="lead">（</span><span studio:id="w" tts:ruby="container" begin="4" end="8"><span tts:ruby="base">歌声</span><span tts:ruby="textContainer"><span studio:id="r1" tts:ruby="text" begin="8" end="4">うた</span></span></span><span studio:id="tail" tts:ruby="container"><span tts:ruby="base">）</span><span tts:ruby="textContainer"><span studio:id="r2" tts:ruby="text">おと</span></span></span></p>
<p xml:id="untimed"><span studio:id="unknown">未定时</span></p>
<p xml:id="cue-line" begin="10" end="12"><span studio:id="cue-word" begin="10" end="12">导唱</span></p>
</body></tt>`;
const preview = (page: Page) => page.getByLabel('卡拉 OK 操作', { exact: true }).getByRole('button', { name: '预览', exact: true });
const body = (page: Page, id: string) => page.locator(`main [data-word-id="${id}"] [class*="syncBody"] [class*="syncText"] > span`);
const ruby = (page: Page, id: string) => page.locator(`main [data-ruby-id="${id}"] [class*="syncText"] > span`);
async function clock(page: Page, ms: number, playing = false) {
  await page.locator('audio').evaluate((audio: HTMLAudioElement, { ms, playing }) => {
    Object.defineProperty(audio, 'currentTime', { configurable: true, writable: true, value: ms / 1000 });
    Object.defineProperty(audio, 'paused', { configurable: true, get: () => !playing });
  }, { ms, playing });
}
async function load(page: Page, source = xml) {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/projects/sample-project/edit');
  await page.locator('audio').evaluate(async (audio: HTMLAudioElement) => {
    const rate = 8000, count = rate * 120, buffer = new ArrayBuffer(44 + count * 2), view = new DataView(buffer);
    const text = (at: number, value: string) => [...value].forEach((char, index) => view.setUint8(at + index, char.charCodeAt(0)));
    text(0, 'RIFF'); view.setUint32(4, 36 + count * 2, true); text(8, 'WAVE'); text(12, 'fmt ');
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    text(36, 'data'); view.setUint32(40, count * 2, true);
    audio.src = URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
    await new Promise<void>(resolve => audio.addEventListener('loadedmetadata', () => resolve(), { once: true }));
  });
  await importLyrics(page, { name: 'preview.ttml' , mimeType: 'application/xml', buffer: Buffer.from(source) });
  await page.getByRole('button', { name: '卡拉 OK', exact: true }).click();
}
for (const theme of ['light', 'dark']) test(`editable preview follows seek with reverse readings, missing timing and cue capsule in ${theme}`, async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await load(page);
  await page.evaluate(async theme=>{const path='/src/shared/theme.ts';const {applyTheme}=await import(path);applyTheme(theme);},theme);
  await expect(preview(page)).toHaveAttribute('aria-pressed', 'false');
  await preview(page).focus(); await page.keyboard.press('Enter');
  await expect(preview(page)).toHaveAttribute('aria-pressed', 'true');
  await clock(page, 6000);
  for (const target of [body(page, 'w'), ruby(page, 'r1')]) await expect(target).toHaveCSS('--karaoke-wipe', '50%');
  await expect(body(page, 'lead')).toHaveCSS('--karaoke-wipe', '100%');
  await expect(body(page, 'tail')).toHaveCSS('--karaoke-wipe', '0%');
  await expect(ruby(page, 'r2')).toHaveCSS('--karaoke-wipe', '0%');
  await expect(body(page, 'unknown')).toHaveCSS('--karaoke-wipe', '0%');
  await clock(page, 7000);
  await expect(body(page, 'w')).toHaveCSS('--karaoke-wipe', '75%');
  await expect(ruby(page, 'r1')).toHaveCSS('--karaoke-wipe', '25%');
  await clock(page, 8000);
  await expect(ruby(page, 'r2')).toHaveCSS('--karaoke-wipe', '100%');
  await page.locator('main [data-line-id="cue-line"]').getByRole('button', { name: '添加行前导唱', exact: true }).click();
  const cue = page.locator('main [data-cue-id]');
  await clock(page, 9500);
  await expect(cue.locator('> span')).toHaveCSS('--karaoke-wipe', '50%');
  expect(await cue.evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
  await body(page, 'w').dblclick();
  const input = page.locator('main').getByRole('textbox', { name: '词 歌声', exact: true });
  await expect(input).toBeFocused();
  await expect(input).not.toHaveCSS('color', 'rgba(0, 0, 0, 0)');
  await input.fill('新歌声'); await input.press('Enter');
  await expect(body(page, 'w')).toHaveText('新歌声');
  await cue.dblclick();
  const cueInput = page.locator('main').getByRole('textbox', { name: '导唱文字', exact: true });
  await cueInput.fill('●●'); await cueInput.press('Enter');
  await expect(cue).toHaveText('●●');
  await cue.click(); await cue.press('Delete'); await expect(cue).toHaveCount(0);
  await page.getByRole('button', { name: '撤销', exact: true }).click(); await expect(cue).toHaveCount(1);
  await clock(page, 6000);
  await preview(page).focus();
  await page.screenshot({ path: info.outputPath(`preview-${theme}.png`) });
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  await expect(page.locator('main')).not.toHaveAttribute('data-karaoke-preview');
  await page.getByRole('button', { name: '卡拉 OK', exact: true }).click();
  await expect(preview(page)).toHaveAttribute('aria-pressed', 'true');
  await preview(page).click();
  await expect(body(page, 'w')).toHaveCSS('background-image', 'none');
  expect(errors).toEqual([]);
});

for (const count of [12, 100]) test(`auto-scroll honors settings and editing with ${count} lyric rows`, async ({ page }, info) => {
  const source = `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:studio="urn:lazulite:studio:draft"><body>${Array.from({ length: count }, (_, i) => `<p xml:id="l${i}" begin="${i + 1}" end="${i + 2}"><span studio:id="w${i}" begin="${i + 1}" end="${i + 2}">歌词 ${i + 1}</span></p>`).join('')}</body></tt>`;
  await load(page, source);
  await preview(page).click();
  const scroller = page.locator('main [data-lyric-list]');
  const last = count - 1;
  await clock(page, (last + 1) * 1000 + 500);
  await expect(body(page, 'w0')).toHaveCSS('--karaoke-wipe', '100%');
  expect(await scroller.evaluate(el => el.scrollTop)).toBe(0);
  // An active inline edit holds the current view until the draft closes.
  await body(page, 'w0').dblclick();
  await clock(page, (last + 1) * 1000 + 500, true);
  await expect(page.locator('main input')).toBeFocused();
  expect(await scroller.evaluate(el => el.scrollTop)).toBe(0);
  await page.locator('main input').press('Escape');
  await expect.poll(() => scroller.evaluate(el => el.scrollTop)).toBeGreaterThan(100);
  await expect(body(page, `w${last}`)).toHaveCSS('--karaoke-wipe', '50%');
  await expect(body(page, `w${last}`)).toBeInViewport();
  await clock(page, 1500, false);
  await page.locator('[data-settings-button]').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: '预览', exact: true }).click();
  await expect(dialog.getByRole('switch', { name: '播放时自动滚动' })).toBeChecked();
  await dialog.getByRole('switch', { name: '播放时自动滚动' }).uncheck();
  await page.keyboard.press('Escape');
  await scroller.evaluate(el => { el.scrollTop = 0; });
  await clock(page, (last + 1) * 1000 + 500, true);
  await expect(body(page, 'w0')).toHaveCSS('--karaoke-wipe', '100%');
  expect(await scroller.evaluate(el => el.scrollTop)).toBe(0);
  await clock(page, 1500, false);
  await page.locator('[data-settings-button]').click();
  await dialog.getByRole('button', { name: '预览', exact: true }).click();
  await expect(dialog.getByRole('switch', { name: '播放时自动滚动' })).not.toBeChecked();
  await page.screenshot({ path: info.outputPath(`settings-${count}.png`) });
  await page.keyboard.press('Escape');
});

test('native audio playback and waveform mouse seeking drive the preview', async ({ page }) => {
  await load(page);
  await preview(page).click();
  await page.locator('audio').evaluate(async (audio: HTMLAudioElement) => { audio.currentTime = 4; await audio.play(); });
  await expect.poll(async () => parseFloat(await body(page, 'w').evaluate(el => el.style.getPropertyValue('--karaoke-wipe')))).toBeGreaterThan(5);
  await page.locator('audio').evaluate((audio: HTMLAudioElement) => audio.pause());
  const wave = page.getByRole('slider', { name: '波形进度', exact: true }), box = (await wave.boundingBox())!;
  await page.mouse.click(box.x + box.width * 6 / 120, box.y + box.height / 2);
  await expect.poll(async () => Number(await page.locator('audio').evaluate((audio: HTMLAudioElement) => audio.currentTime))).toBeGreaterThan(5.8);
  const percent = await body(page, 'w').evaluate(el => parseFloat(el.style.getPropertyValue('--karaoke-wipe')));
  expect(percent).toBeGreaterThan(45); expect(percent).toBeLessThan(55);
});

test('preview keeps word drag, history and multi-selection editable', async ({ page }) => {
  await load(page, '<tt xmlns="http://www.w3.org/ns/ttml" xmlns:studio="urn:lazulite:studio:draft"><body><p begin="1" end="4"><span studio:id="alpha" begin="1" end="2">Alpha</span><span studio:id="beta" begin="3" end="4">Beta</span></p></body></tt>');
  await preview(page).click(); await clock(page, 1500);
  const words = page.locator('main [data-word-id]');
  const a = (await words.first().boundingBox())!, b = (await words.last().boundingBox())!;
  await page.mouse.move(a.x + 3, a.y + 30); await page.mouse.down();
  await page.mouse.move(a.x + 11, a.y + 30);
  await expect(page.locator('body > [class*="dragGhost"]')).toHaveCount(1);
  await page.mouse.move(b.x + b.width - 3, b.y + 30); await page.mouse.up();
  await expect(words.first()).toHaveText('Beta');
  await expect(body(page, 'alpha')).toHaveCSS('--karaoke-wipe', '50%');
  await page.getByRole('button', { name: '撤销', exact: true }).click(); await expect(words.first()).toHaveText('Alpha');
  await page.getByRole('button', { name: '重做', exact: true }).click(); await expect(words.first()).toHaveText('Beta');
  await words.first().click(); await words.last().click({ modifiers: ['Control'] });
  await expect(page.locator('main [data-word-id][data-selected]')).toHaveCount(2);
  await expect(preview(page)).toHaveAttribute('aria-pressed', 'true');
});
