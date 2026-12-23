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
it('PROBE trace', async () => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
  });
  const tab = await context.newPage();
  await tab.goto(`${origin}/d/ws/ferrets?crowd=40&theme=studio-light&scroll=real`);
  await tab.waitForSelector('[data-sbar-session]');
  await settled(tab, { within: 30_000 });
  const row = await tab.locator('[data-sbar-session]').first().boundingBox();
  if (row === null) throw new Error('no row');
  await tab.mouse.move(row.x + 50, row.y + 20);
  for (let i = 0; i < 7; i += 1) await tab.mouse.wheel(0, 300);
  await tab.evaluate(() => new Promise(done => setTimeout(done, 700)));
  const st = () => tab.evaluate(() => {
    const l = document.querySelector('.fy-sbar__list');
    return { top: Math.round(l?.scrollTop ?? -1), h: l?.scrollHeight, c: l?.clientHeight, rows: document.querySelectorAll('[data-sbar-session]').length, store: window.sessionStorage.getItem('fy:app:scroll')?.replace(/page:[0-9a-f-]+/g, 'page') };
  });
  console.log('PROBEOUT before', JSON.stringify(await st()));
  await tab.locator('[data-sbar-session]').nth(0).click();
  await tab.waitForSelector('[data-composer-send]', { timeout: 30_000 });
  await settled(tab, { within: 30_000 });
  console.log('PROBEOUT inchat', JSON.stringify(await tab.evaluate(() => window.sessionStorage.getItem('fy:app:scroll')?.replace(/page:[0-9a-f-]+/g, 'page'))));
  await tab.goBack();
  await tab.evaluate(() => {
    (window as unknown as { __t: number[] }).__t = [];
    const tick = () => {
      const l = document.querySelector('.fy-sbar__list');
      (window as unknown as { __t: number[] }).__t.push(l === null ? -1 : Math.round(l.scrollTop));
      setTimeout(tick, 100);
    };
    tick();
  });
  await tab.waitForSelector('[data-sbar-session]');
  await tab.evaluate(() => new Promise(done => setTimeout(done, 2500)));
  console.log('PROBEOUT after', JSON.stringify(await st()));
  console.log('PROBEOUT trace', JSON.stringify(await tab.evaluate(() => (window as unknown as { __t: number[] }).__t)));
  expect(true).toBe(true);
  await context.close();
});
