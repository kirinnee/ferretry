import { afterAll, beforeAll, describe, it, setDefaultTimeout } from 'bun:test';
import type { Browser } from 'playwright-core';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(180_000);
const scene = new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname;
const sceneHost = visualScene({ entry: scene, shots: 'NOTICE' });
let browser: Browser;
beforeAll(async () => {
  browser = await sharedChromium();
}, 400_000);
afterAll(() => undefined);

describe('a notice on a phone', () => {
  it('draws the notice page', async () => {
    const dir = process.env.FY_SHOTS_DIR ?? '/tmp';
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
    const tab = await context.newPage();
    try {
      await tab.goto(`${sceneHost.origin()}/d/ws/agenda?theme=studio-light`);
      await tab.waitForSelector('text=Invented question number 1?', { timeout: 40_000 }).catch(() => undefined);
      await settled(tab, { within: 30_000 });
      await tab.getByText('Invented question number 1?', { exact: true }).first().click();
      await settled(tab, { within: 20_000 });
      await tab.screenshot({ path: `${dir}/notice-390.jpg`, type: 'jpeg', quality: 80, fullPage: true });
    } finally {
      await context.close();
    }
  });
});
