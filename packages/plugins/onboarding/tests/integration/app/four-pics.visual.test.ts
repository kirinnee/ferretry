/** Throwaway: pictures of the four tiles and the looking page. */
import { describe, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/four-scene.tsx', from: import.meta.dir, shots: 'FOURPICS' });
const CASES = ['tiles'];
const CELLS = [
  { width: 1280, height: 720 },
  { width: 390, height: 844 },
  { width: 344, height: 844 },
];
for (const cell of CELLS)
  describe(`four ${cell.width}`, () => {
    for (const kase of CASES)
      it(kase, () =>
        scene.open({ ...cell, mode: 'light' as const }, async (page, run) => {
          await page.setViewportSize({ width: cell.width, height: cell.height });
          await run.goto(`/?theme=watercolour-light&case=${kase}`);
          await page.waitForSelector('[data-scene-ready]');
          await page.waitForTimeout(900);
          await settled(page);
          const m = await page.evaluate(() => ({
            scrollW: document.documentElement.scrollWidth,
            clientW: document.documentElement.clientWidth,
            scrollH: document.documentElement.scrollHeight,
            view: window.innerHeight,
            lastBottom: Math.round(Math.max(0, ...[...document.querySelectorAll('.fy-ex-choices button, .fy-ex-choices a')].map(b => b.getBoundingClientRect().bottom))),
            scrolls: [...document.querySelectorAll('*')].filter(e => { const o = getComputedStyle(e).overflowY; return (o === 'auto' || o === 'scroll') && e.scrollHeight > e.clientHeight + 1; }).map(e => e.className.toString().slice(0, 40) + ':' + (e.scrollHeight - e.clientHeight)),
            elseBottom: Math.round(document.querySelector('[data-express-go="else"]')?.getBoundingClientRect().bottom ?? -1),
            boxes: [...document.querySelectorAll('*')].filter(e => e.scrollHeight > e.clientHeight + 1 && e.clientHeight > 100).map(e => e.tagName + '.' + e.className.toString().slice(0, 30) + ' sh=' + e.scrollHeight + ' ch=' + e.clientHeight + ' ov=' + getComputedStyle(e).overflowY).slice(0, 8),
            tileRight: Math.round(Math.max(0, ...[...document.querySelectorAll('.fy-ex-pick')].map(b => b.getBoundingClientRect().right))),
          }));
          console.log('MEASURE', cell.width, kase, JSON.stringify(m));
          await run.shot(page, `${cell.width}-${kase}`, { fullPage: cell.width !== 1280 });
        }),
      );
  });
