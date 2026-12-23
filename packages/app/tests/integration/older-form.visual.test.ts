import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Browser } from 'playwright-core';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(180_000);
const scene = new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname;
const sceneHost = visualScene({ entry: scene, shots: 'OLDERFORM' });
let browser: Browser;
beforeAll(async () => {
  browser = await sharedChromium();
}, 400_000);
afterAll(() => undefined);

describe('an older form on a phone', () => {
  it('draws three field types, empty and filled', async () => {
    const dir = process.env.FY_OLDERFORM_SHOTS_DIR ?? '/tmp';
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
    const tab = await context.newPage();
    try {
      await tab.goto(`${sceneHost.origin()}/d/ws/agenda?theme=studio-light`);
      await tab.waitForSelector('text=Invented question number 1?', { timeout: 40_000 }).catch(() => undefined);
      await settled(tab, { within: 30_000 });
      await tab.getByText('Invented question number 1?', { exact: true }).first().click();
      try {
        await tab.waitForSelector('[data-form-field="Region-a"]', { timeout: 40_000 });
      } catch (error) {
        await tab.screenshot({ path: `${dir}/older-form-fail.jpg`, type: 'jpeg', quality: 60 });
        throw new Error(`not drawn: ${String(error).slice(0, 80)} TEXT: ${(await tab.locator('body').innerText()).slice(0, 900)}`);
      }
      await settled(tab, { within: 30_000 });
      await tab.screenshot({ path: `${dir}/older-form-empty.jpg`, type: 'jpeg', quality: 80, fullPage: true });
      await tab.locator('[data-form-field="1"] label', { hasText: 'South' }).click();
      await tab.locator('[data-form-field="Region-a"] label', { hasText: 'Page' }).click();
      await tab.locator('[data-form-field="Region-a"] label', { hasText: 'Chat' }).click();
      await tab.locator('[data-form-field="3"] textarea').fill('Call me before the move.');
      await settled(tab, { within: 10_000 });
      await tab.screenshot({ path: `${dir}/older-form-filled.jpg`, type: 'jpeg', quality: 80, fullPage: true });
      expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    } finally {
      await context.close();
    }
  });
});
