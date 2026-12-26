/** Throwaway pictures of the Nix first pages. FY_NIXPAGES_SHOTS_DIR keeps <width>-<case>.png. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/nix-pages-scene.tsx', from: import.meta.dir, shots: 'NIXPAGES' });
const CASES = ['e1', 'e2', 'e4', 'e5', 'c1'];
const CELLS = [
  { width: 1280, height: 720 },
  { width: 390, height: 844 },
];
for (const cell of CELLS)
  describe(`nix pages ${cell.width}`, () => {
    for (const kase of CASES)
      it(kase, () =>
        scene.open({ width: cell.width, mode: 'light' as const }, async (page, run) => {
          await page.setViewportSize(cell);
          await run.goto(`/?theme=watercolour-light&case=${kase}`);
          await page.waitForSelector('[data-step-page]');
          await settled(page);
          expect(await page.evaluate(() => document.documentElement.dataset.style)).toBe('paint');
          await run.shot(page, `${cell.width}-${kase}`, { fullPage: true });
          const over = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
          console.log('SCROLL', cell.width, kase, over);
        }),
      );
  });
