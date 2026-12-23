import { beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import type { Browser, Page } from 'playwright-core';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);
let browser: Browser;
let origin = '';
const sceneHost = visualScene({ entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname });
beforeAll(async () => {
  browser = await sharedChromium();
  origin = sceneHost.origin();
}, 400_000);
const st = (tab: Page) =>
  tab.evaluate(() => {
    const l = document.querySelector('.fy-sbar__list');
    return { top: Math.round(l?.scrollTop ?? -1), sh: l?.scrollHeight, hold: l?.getAttribute('data-list-place'), rows: document.querySelectorAll('[data-sbar-session]').length };
  });
const store = (tab: Page) => tab.evaluate(() => window.sessionStorage.getItem('fy:app:scroll')?.replace(/page:[0-9a-f-]+/g, 'page'));
const sample = (tab: Page) =>
  tab.evaluate(() => {
    const w = window as unknown as { __s: unknown[] };
    w.__s = [];
    const t0 = performance.now();
    const tick = () => {
      const l = document.querySelector('.fy-sbar__list');
      w.__s.push([Math.round(performance.now() - t0), l === null ? -1 : Math.round(l.scrollTop), l?.scrollHeight ?? -1, l?.getAttribute('data-list-place') ?? '']);
      setTimeout(tick, 250);
    };
    tick();
  });
const pause = (tab: Page, ms: number) => tab.evaluate(t => new Promise(done => setTimeout(done, t)), ms);
const menu = async (tab: Page, sel: string, to: string) => {
  await tab.click(sel);
  await tab.waitForSelector('.fy-drawer--overlay');
  await tab.locator(`.fy-drawer--overlay a[href$="${to}"]`).first().click();
};
for (let n = 0; n < 3; n += 1)
  it.concurrent(`OLD ${n}`, async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
    const tab = await context.newPage();
    await tab.goto(`${origin}/d/ws/ferrets?crowd=40&theme=studio-light&scroll=real`);
    await tab.waitForSelector('[data-sbar-session]');
    await settled(tab, { within: 30_000 });
    await tab.locator('[data-sbar-session="zoe"]').first().click();
    await tab.waitForSelector('[data-composer-send]');
    await settled(tab, { within: 30_000 });
    await menu(tab, 'button[data-chat-menu]', '/ferrets');
    await tab.waitForSelector('[data-sbar-session]');
    await pause(tab, 1500);
    const row = await tab.locator('[data-sbar-session]').first().boundingBox();
    if (row === null) throw new Error('no row');
    await tab.mouse.move(row.x + 50, row.y + 20);
    for (let i = 0; i < 7; i += 1) await tab.mouse.wheel(0, 300);
    await pause(tab, 1500);
    console.log(`PROBEOUT ${n} scrolled`, JSON.stringify(await st(tab)), await store(tab));
    await menu(tab, '[data-slot="phone-title"] button[aria-label="Menu"]', '/insights');
    await tab.waitForSelector('[data-slot="phone-title"]');
    await menu(tab, '[data-slot="phone-title"] button[aria-label="Menu"]', '/ferrets');
    await tab.waitForSelector('[data-sbar-session]');
    await pause(tab, 2500);
    console.log(`PROBEOUT ${n} afterInsights`, JSON.stringify(await st(tab)), await store(tab));
    await tab.reload();
    await sample(tab);
    await tab.waitForSelector('[data-sbar-session]');
    await pause(tab, 6000);
    console.log(`PROBEOUT ${n} afterReload`, JSON.stringify(await st(tab)), await store(tab));
    console.log(`PROBEOUT ${n} series`, JSON.stringify(await tab.evaluate(() => (window as unknown as { __s: unknown[] }).__s)));
    expect(true).toBe(true);
    await context.close();
  });
