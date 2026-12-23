import { mkdirSync } from 'node:fs';
import { beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import type { Browser } from 'playwright-core';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);
let browser: Browser;
let origin = '';
const sceneHost = visualScene({ entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname });
beforeAll(async () => {
  browser = await sharedChromium();
  origin = sceneHost.origin();
}, 400_000);
const dir = process.env.PICDIR ?? '/tmp/listplace-pics';
for (const mode of ['light', 'dark'] as const)
  it.concurrent(`PICS ${mode}`, async () => {
    mkdirSync(dir, { recursive: true });
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      hasTouch: true,
      isMobile: true,
      colorScheme: mode,
    });
    const tab = await context.newPage();
    await tab.goto(`${origin}/d/ws/ferrets?crowd=40&style=paint&mode=${mode}&scroll=real`);
    await tab.waitForSelector('[data-sbar-session]');
    await settled(tab, { within: 30_000 });
    const row = await tab.locator('[data-sbar-session]').first().boundingBox();
    if (row === null) throw new Error('no row');
    await tab.mouse.move(row.x + 50, row.y + 20);
    for (let i = 0; i < 5; i += 1) await tab.mouse.wheel(0, 300);
    await tab.evaluate(() => new Promise(done => setTimeout(done, 700)));
    const first = await tab.evaluate(() => {
      const box = document.querySelector('.fy-sbar__list')?.getBoundingClientRect();
      const rows = [...document.querySelectorAll('[data-sbar-session]')];
      return rows.find(r => box !== undefined && r.getBoundingClientRect().bottom > box.top + 1)?.getAttribute('data-sbar-session') ?? '';
    });
    await tab.screenshot({ path: `${dir}/${mode}-1-scrolled-${first}.png` });
    await tab.locator(`[data-sbar-session="${first}"]`).first().click();
    await tab.waitForSelector('[data-composer-send]', { timeout: 30_000 });
    await settled(tab, { within: 30_000 });
    await tab.screenshot({ path: `${dir}/${mode}-2-chat.png` });
    await tab.click('button[data-chat-menu]');
    await tab.waitForSelector('.fy-drawer--overlay');
    await tab.locator('.fy-drawer--overlay a[href$="/ferrets"]').first().click();
    await tab.waitForSelector('[data-sbar-session]');
    await tab.evaluate(() => new Promise(done => setTimeout(done, 1500)));
    const now = await tab.evaluate(() => {
      const box = document.querySelector('.fy-sbar__list')?.getBoundingClientRect();
      const rows = [...document.querySelectorAll('[data-sbar-session]')];
      return rows.find(r => box !== undefined && r.getBoundingClientRect().bottom > box.top + 1)?.getAttribute('data-sbar-session') ?? '';
    });
    await tab.screenshot({ path: `${dir}/${mode}-3-back-${now}.png` });
    console.log(`PROBEOUT ${mode} was ${first} now ${now}`);
    expect(true).toBe(true);
    await context.close();
  });
