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
    return {
      top: Math.round(l?.scrollTop ?? -1),
      sh: l?.scrollHeight,
      hold: l?.getAttribute('data-list-place'),
      kids: l === null ? [] : [...l.children].map(c => `${c.tagName}.${String(c.getAttribute('aria-label') ?? c.className).slice(0, 18)}:${Math.round(c.getBoundingClientRect().height)}`),
    };
  });
for (let n = 0; n < 6; n += 1)
  it.concurrent(`BACK ${n}`, async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
    const tab = await context.newPage();
    await tab.goto(`${origin}/d/ws/ferrets?crowd=40&theme=studio-light&scroll=real`);
    await tab.waitForSelector('[data-sbar-session]');
    await settled(tab, { within: 30_000 });
    const row = await tab.locator('[data-sbar-session]').first().boundingBox();
    if (row === null) throw new Error('no row');
    await tab.mouse.move(row.x + 50, row.y + 20);
    for (let i = 0; i < 7; i += 1) await tab.mouse.wheel(0, 300);
    await tab.evaluate(() => new Promise<void>(done => { let last = ''; let same = 0; const tick = () => { const l = document.querySelector('.fy-sbar__list'); const now = `${l?.scrollTop}/${l?.scrollHeight}`; same = now === last ? same + 1 : 0; last = now; if (same >= 30) done(); else requestAnimationFrame(tick); }; tick(); }));
    const before = await st(tab);
    const first = await tab.evaluate(() => {
      const box = document.querySelector('.fy-sbar__list')?.getBoundingClientRect();
      return [...document.querySelectorAll('[data-sbar-session]')].find(r => box !== undefined && r.getBoundingClientRect().bottom > box.top + 1)?.getAttribute('data-sbar-session') ?? '';
    });
    await tab.locator(`[data-sbar-session="${first}"]`).first().click();
    await tab.waitForSelector('[data-composer-send]', { timeout: 30_000 });
    await settled(tab, { within: 30_000 });
    await tab.goBack();
    await tab.evaluate(() => {
      const w = window as unknown as { __s: unknown[] };
      w.__s = [];
      const t0 = performance.now();
      const tick = () => {
        const l = document.querySelector('.fy-sbar__list');
        w.__s.push([Math.round(performance.now() - t0), l === null ? -1 : Math.round(l.scrollTop), l?.scrollHeight ?? -1, l?.getAttribute('data-list-place') ?? '']);
        setTimeout(tick, 100);
      };
      tick();
    });
    await tab.waitForSelector('[data-sbar-session]');
    await tab.evaluate(() => new Promise(done => setTimeout(done, 5000)));
    const after = await st(tab);
    const diff = after.top - before.top;
    console.log(`PROBEOUT ${n} diff=${diff} before ${JSON.stringify(before)} after ${JSON.stringify(after)}`);
    if (diff !== 0) console.log(`PROBEOUT ${n} series ${JSON.stringify(await tab.evaluate(() => (window as unknown as { __s: unknown[] }).__s))}`);
    expect(true).toBe(true);
    await context.close();
  });
