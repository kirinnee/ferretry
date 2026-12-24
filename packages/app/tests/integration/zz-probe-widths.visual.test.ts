import { beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Browser } from 'playwright-core';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';
setDefaultTimeout(120_000);
const scene = new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname;
const sceneHost = visualScene({ entry: scene });
let browser: Browser;
let origin = '';
beforeAll(async () => { browser = await sharedChromium(); origin = sceneHost.origin(); }, 400_000);
describe('probe', () => {
  it('widths', async () => {
    const out: string[] = [];
    for (const width of [390, 639, 640, 700, 767, 768]) {
      for (const [path, ready, sel] of [['/d/ws/ferrets/zoe/add-skills', '[data-add-skills-page]', '[data-add-skills-back]'], ['/d/ws/ferrets/zoe/move', '[data-move-page]', '[data-move-page] svg']] as const) {
        const context = await browser.newContext({ viewport: { width, height: 844 }, isMobile: width < 768, hasTouch: width < 768 });
        const tab = await context.newPage();
        await tab.goto(`${origin}${path}?theme=studio-light`);
        await tab.waitForSelector(ready, { timeout: 30_000 });
        await settled(tab, { within: 30_000 });
        const r = await tab.evaluate((s) => {
          const menu = document.querySelector('.fy-chat-menu')?.getBoundingClientRect();
          const first = document.querySelector(s)?.getBoundingClientRect();
          return { menu: menu ? [Math.round(menu.left), Math.round(menu.right), Math.round(menu.top + menu.height / 2)] : null, first: first ? [Math.round(first.left), Math.round(first.right), Math.round(first.top + first.height / 2)] : null };
        }, sel);
        out.push(`${width} ${path.split('/').pop()} menu ${JSON.stringify(r.menu)} first ${JSON.stringify(r.first)}`);
        await context.close();
      }
    }
    console.log('PROBE\n' + out.join('\n'));
    expect(out.length).toBeGreaterThan(0);
  });
});
