/** Throwaway pictures of "Nix first". FY_NIXFIRST_SHOTS_DIR keeps <width>-<mode>-<case>.png. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/nix-scene.tsx', from: import.meta.dir, shots: 'NIXFIRST' });
const CASES = ['e1', 'e2', 'e3', 'e4', 'e5', 'e6', 'c1-ticked', 'c1-unticked', 'c1-nix', 'c1-nochrome'];
const CELLS = [
  { width: 390, mode: 'light' as const },
  { width: 390, mode: 'dark' as const },
  { width: 1280, mode: 'light' as const },
];
for (const cell of CELLS)
  describe(`nix first ${cell.width} ${cell.mode}`, () => {
    for (const kase of CASES) {
      // dark only where asked: E2 and C1 (all three); the no-Chrome picture is 390 light only
      if (cell.mode === 'dark' && !(kase === 'e2' || ['c1-ticked', 'c1-unticked', 'c1-nix'].includes(kase))) continue;
      if (kase === 'c1-nochrome' && !(cell.width === 390 && cell.mode === 'light')) continue;
      it(kase, () =>
        scene.open(cell, async (page, run) => {
          // the Custom pages hold their list in a scroll area: a tall window shows every row
          if (kase.startsWith('c1')) await page.setViewportSize({ width: cell.width, height: cell.width === 390 ? 1500 : 1000 });
          await run.goto(`/?theme=watercolour-${cell.mode}&case=${kase}`);
          await page.waitForSelector('[data-step-page]');
          if (kase === 'c1-nochrome') await page.locator('input[type=checkbox]').nth(3).evaluate(el => (el as HTMLInputElement).click());
          await settled(page);
          if (kase === 'e3' && cell.width === 390)
            console.log('PROBE', JSON.stringify(await page.evaluate(() => {
              const r = (q: string) => { const e = document.querySelector(q); if (e === null) return null; const b = e.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height), getComputedStyle(e).position, getComputedStyle(e).visibility, getComputedStyle(e).display]; };
              return { note: r('.fy-spf__note'), said: r('[data-express-installing]'), footer: r('.fy-spf__footer'), actions: r('.fy-spf__actions'), frame: r('.fy-spf'), vh: innerHeight, sh: document.documentElement.scrollHeight };
            })));
          const style = await page.evaluate(() => document.documentElement.dataset.style);
          expect(style).toBe('paint');
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          expect(overflow, `${kase}: no sideways scroll`).toBeLessThanOrEqual(0);
          await run.shot(page, `${cell.width}-${cell.mode}-${kase}`, { fullPage: true });
        }),
      );
    }
  });
