/**
 * The Loop part of a task in a real browser over invented data: three rounds, a ferret that waits for a free place and one value
 * nobody knows. Set `FY_LOOPPART_SHOTS_DIR` to keep `loop-part-<width>-<look>.png` (390 and 1280 px, light and dark).
 */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/loop-part-scene.tsx', from: import.meta.dir, shots: 'LOOPPART' });

describe('the Loop part of a task', () => {
  for (const width of [390, 1280])
    for (const mode of ['light', 'dark'] as const)
      it(`draws three rounds, a waiting ferret and a value not known at ${String(width)} px, ${mode}`, () =>
        scene.open({ width, scheme: mode }, async (page, run) => {
          await run.goto(`/?theme=studio-${mode}`);
          await page.waitForSelector('[data-section="loop"]');
          await settled(page);
          expect(await page.locator('[data-round]').count()).toBe(3);
          const text = (await page.locator('[data-section="loop"]').textContent()) ?? '';
          expect(text).toContain('not known');
          expect(text).toContain('waits for a free place');
          expect(text).toContain('Small notes');
          expect(text).not.toContain('$0.00');
          // On a phone every figure is on the screen: nothing hides behind a sideways scroll.
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
          ).toBe(0);
          const outside = await page.evaluate(
            () =>
              [...document.querySelectorAll('[data-section="loop"] td')].filter(
                cell => cell.getBoundingClientRect().right > document.documentElement.clientWidth + 1,
              ).length,
          );
          expect(outside).toBe(0);
          await run.shot(page, `loop-part-${String(width)}-${mode}`, { fullPage: true });
          expect(run.errors).toEqual([]);
        }));
});
