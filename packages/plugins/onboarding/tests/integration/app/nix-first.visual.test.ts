/** Throwaway pictures of "Nix first". FY_NIXFIRST_SHOTS_DIR keeps <width>-<mode>-<case>.png. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/nix-scene.tsx', from: import.meta.dir, shots: 'NIXFIRST' });
const CASES = ['e1', 'e2', 'e3', 'e4', 'e5', 'e6', 'c1-ticked', 'c1-unticked', 'c1-nix'];
const CELLS = [
  { width: 390, mode: 'light' as const },
  { width: 390, mode: 'dark' as const },
  { width: 1280, mode: 'light' as const },
];
for (const cell of CELLS)
  describe(`nix first ${cell.width} ${cell.mode}`, () => {
    for (const kase of CASES) {
      // dark only where asked: E2 and C1 (all three)
      if (cell.mode === 'dark' && !(kase === 'e2' || kase.startsWith('c1'))) continue;
      it(kase, () =>
        scene.open(cell, async (page, run) => {
          await run.goto(`/?theme=watercolour-${cell.mode}&case=${kase}`);
          await page.waitForSelector('[data-step-page]');
          await settled(page);
          const style = await page.evaluate(() => document.documentElement.dataset.style);
          expect(style).toBe('paint');
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          expect(overflow, `${kase}: no sideways scroll`).toBeLessThanOrEqual(0);
          await run.shot(page, `${cell.width}-${cell.mode}-${kase}`, { fullPage: true });
        }),
      );
    }
  });
