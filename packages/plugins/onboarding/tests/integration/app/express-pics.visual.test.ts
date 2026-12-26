/** Throwaway: pictures of Express with the programs. */
import { describe, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/express-scene.tsx', from: import.meta.dir, shots: 'EXPICS' });
const CASES = ['e1', 'e2', 'e2-wrong', 'foot', 'e4', 'e6', 'end'];
const CELLS = [
  { width: 1280, height: 720 },
  { width: 390, height: 844 },
];
for (const cell of CELLS)
  describe(`express ${cell.width}`, () => {
    for (const kase of CASES)
      it(kase, () =>
        scene.open({ ...cell, mode: 'light' as const }, async (page, run) => {
          await page.setViewportSize({ width: cell.width, height: cell.height });
          await run.goto(`/?theme=watercolour-light&case=${kase}`);
          await page.waitForSelector('[data-scene-ready]');
          await page.waitForTimeout(900);
          await settled(page);
          const m = await page.evaluate(() => {
            const footer = document.querySelector('[data-step-footer], .fy-spf__footer')?.getBoundingClientRect();
            const next = document.querySelector('[data-step-next]')?.getBoundingClientRect();
            return {
              scrollH: document.documentElement.scrollHeight,
              clientH: document.documentElement.clientHeight,
              footerTop: footer === undefined ? null : Math.round(footer.top),
              nextTop: next === undefined ? null : Math.round(next.top),
              lastBottom: Math.round(Math.max(0, ...[...document.querySelectorAll('.fy-ex-choices button, .fy-ex-choices a')].map(b => b.getBoundingClientRect().bottom))),
              view: window.innerHeight,
              text: document.body.innerText.slice(0, 160).replace(/\n/g, ' | '),
            };
          });
          console.log('MEASURE', cell.width, kase, JSON.stringify(m));
          await run.shot(page, `${cell.width}-${kase}`, { fullPage: cell.width === 390 && kase !== 'foot' });
        }),
      );
  });
