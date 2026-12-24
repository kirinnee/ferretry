/** The long form is open and scrolled down; the item closes under him: the block's top and "Answered" are on the screen (measured), 390 and 1280. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/unsent-live-scene.tsx', from: import.meta.dir, shots: 'UNSENT_LIVE' });

describe('the block comes into view when the item closes under him', () => {
  for (const width of [390, 1280]) {
    it(`long form scrolled down, answered elsewhere (${width} px)`, () =>
      scene.open({ width, scheme: 'light' }, async (page, run) => {
        await run.goto('/?theme=studio-light');
        await page.waitForSelector('[data-item-count]');
        await settled(page);
        const before = await page.evaluate(() => {
          const sheet = document.querySelector('.fy-ask-sheet') as HTMLElement;
          sheet.scrollTop = sheet.scrollHeight;
          return { top: sheet.scrollTop, scrollable: sheet.scrollHeight > sheet.clientHeight };
        });
        expect(before.scrollable, 'the sheet scrolls here').toBe(true);
        expect(before.top, 'and it is scrolled down').toBeGreaterThan(100);
        await run.shot(page, `live-1-scrolled-${width}`);
        await page.evaluate(() => (window as unknown as Record<string, () => void>).__close?.());
        await page.waitForSelector('[data-ask-unsent]', { timeout: 10_000 });
        await settled(page);
        const after = await page.evaluate(() => {
          const rect = (selector: string) => {
            const box = document.querySelector(selector)?.getBoundingClientRect();
            return box === undefined ? null : { top: box.top, bottom: box.bottom };
          };
          return { block: rect('[data-ask-unsent]'), answered: rect('[data-ask-closed]'), height: window.innerHeight };
        });
        await run.shot(page, `live-2-closed-${width}`);
        expect(after.answered, '"Answered" is drawn').not.toBeNull();
        expect(after.block, 'the block is drawn').not.toBeNull();
        expect((after.answered as { top: number }).top, '"Answered" top is on the screen').toBeGreaterThanOrEqual(0);
        expect((after.block as { top: number }).top, 'the block top is on the screen').toBeGreaterThanOrEqual(0);
        expect((after.block as { top: number }).top, 'the block top is within the screen').toBeLessThan(after.height);
        expect(run.errors).toEqual([]);
      }));
  }
});
