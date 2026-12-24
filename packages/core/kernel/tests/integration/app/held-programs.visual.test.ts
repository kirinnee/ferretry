/** THROWAWAY: pictures of the held-change card with the hold-on-programs sentences, 390 and 1280, light and dark. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/held-programs-scene.tsx', from: import.meta.dir, shots: 'HOLDWORDS' });

describe('held card words', () => {
  for (const width of [390, 1280])
    for (const scheme of ['light', 'dark'] as const)
      for (const view of ['new', 'long', 'hooks'])
        it(`${view} at ${String(width)} ${scheme}`, () =>
          scene.open({ width, scheme }, async (page, run) => {
            await run.goto(`/?theme=studio-${scheme}&view=${view}`);
            await page.waitForSelector('[data-scene-ready] *');
            await settled(page);
            const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
            console.log(`SCROLL ${view} ${String(width)} ${scheme} overflow=${String(over)}`);
            await run.shot(page, `${view}-${String(width)}-${scheme}`, { fullPage: true });
            expect(over).toBeLessThanOrEqual(0);
            expect(run.errors).toEqual([]);
          }));
});
