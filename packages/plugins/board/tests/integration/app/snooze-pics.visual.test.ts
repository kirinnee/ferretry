import { expect, it } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { settled, visualScene } from '@ferretry/app/testing/browser';
const scene = visualScene({ entry: 'fixtures/snooze-scene.tsx', from: import.meta.dir });
const OUT = process.env.PICS ?? '/tmp/pics';
mkdirSync(OUT, { recursive: true });
for (const width of [390, 1280])
  for (const scheme of ['light', 'dark'] as const)
    for (const task of ['', 'F3', 'F5'])
      it(`${width} ${scheme} ${task}`, () =>
        scene.open({ width, scheme }, async (page, run) => {
          await run.goto(`/?theme=studio-${scheme}${task === '' ? '' : `&task=${task}`}`);
          await page.waitForSelector(task === '' ? '[data-seg="snooze"]' : '[data-section="snooze"]');
          await settled(page);
          await page.screenshot({ path: `${OUT}/${width}-${scheme}-${task || 'cards'}.png` });
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
          const cut = await page.evaluate(() => [...document.querySelectorAll('[data-seg="snooze"]')].filter(n => { const c = n.closest('.fy-board-card')!.getBoundingClientRect(); return n.getBoundingClientRect().right > c.right; }).length);
          expect(cut).toBe(0);
        }));
