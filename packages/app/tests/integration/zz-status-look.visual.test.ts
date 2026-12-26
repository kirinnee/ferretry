import { beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(240_000);
const scene = new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname;
const sceneHost = visualScene({ entry: scene });
const OUT = process.env.WALK_SHOTS ?? '/tmp/status-built';
let origin = '';
beforeAll(async () => {
  await sharedChromium();
  origin = sceneHost.origin();
  mkdirSync(OUT, { recursive: true });
}, 400_000);

describe('the built Status page and the phone dock', () => {
  for (const width of [344, 390, 1280]) {
    it(`status at ${width}, light, and the dock`, async () => {
      const browser = await sharedChromium();
      const phone = width < 700;
      const context = await browser.newContext({
        viewport: { width, height: phone ? 844 : 900 },
        deviceScaleFactor: 1,
        hasTouch: phone,
        isMobile: phone,
        colorScheme: 'light',
      });
      const tab = await context.newPage();
      tab.setDefaultTimeout(30_000);
      await tab.goto(`${origin}/d/ws/status?look=default`);
      await tab.waitForSelector('[data-status]', { timeout: 60_000 });
      await settled(tab, { within: 30_000 });
      await new Promise(done => setTimeout(done, 1500));
      await tab.screenshot({ path: `${OUT}/${width}-status-light.jpg`, type: 'jpeg', quality: 60, fullPage: true });
      const sizes = await tab.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
      console.log(`LOOK|${width}|scroll ${sizes[0]} of ${sizes[1]}`);
      expect(sizes[0]).toBeLessThanOrEqual(sizes[1] ?? 0);
      if (phone) {
        await tab.click('button[aria-label="Menu"]');
        await tab.waitForSelector('.fy-drawer--overlay');
        await new Promise(done => setTimeout(done, 800));
        const seen = await tab.evaluate(() => {
          const drawer = document.querySelector('.fy-drawer')?.getBoundingClientRect();
          return {
            drawerRight: drawer?.right ?? 0,
            cells: [...document.querySelectorAll('nav[data-nav="dock"] .fy-nav__item')].map(item => {
              const box = item.getBoundingClientRect();
              const label = item.querySelector('.sr-only, .fy-nav__label');
              return { text: (label?.textContent ?? '').trim(), left: Math.round(box.left), right: Math.round(box.right), width: Math.round(box.width), height: Math.round(box.height), labelClipped: label === null ? false : label.scrollWidth > label.clientWidth };
            }),
          };
        });
        console.log(`LOOK|${width}|dock ${JSON.stringify(seen)}`);
        await tab.screenshot({ path: `${OUT}/${width}-dock-light.jpg`, type: 'jpeg', quality: 60 });
        for (const cell of seen.cells) {
          expect(cell.height, `${cell.text} is a finger tall`).toBeGreaterThanOrEqual(44);
          expect(cell.width, `${cell.text} is a finger wide`).toBeGreaterThanOrEqual(40);
          expect(cell.right, `${cell.text} inside the drawer`).toBeLessThanOrEqual(seen.drawerRight + 1);
        }
        expect(seen.cells.map(cell => cell.text)).toEqual(['Ferrets', 'Inbox', 'Projects', 'Status', 'Insights', 'Settings']);
      }
      await context.close();
    });
  }
});
