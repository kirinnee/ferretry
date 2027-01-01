/**
 * THE TIME OF A YES IS IN SIGHT WITH THE BUTTON THAT GIVES IT, by what Chrome says stands there: in the app's own Requests window, with every text on the
 * card as long as it may be, before anything is scrolled. FY_WORKER_ASK_SHOTS_DIR keeps pictures.
 */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene, waitFor } from '@ferretry/app/testing/browser';
import type { Page } from 'playwright-core';

const scene = visualScene({ entry: 'fixtures/ask-card-scene.tsx', from: import.meta.dir, shots: 'WORKER_ASK' });
const YES = '[data-requests-answers] [data-worker-ask-yes]';
const NO = '[data-requests-answers] [data-worker-ask-no]';

/** Whether a part is whole on the screen, nothing lies over it, and no word of it is cut. */
const inSight = (page: Page, selector: string): Promise<string> =>
  page.evaluate(wanted => {
    const part = document.querySelector<HTMLElement>(wanted);
    if (part === null) return 'not there';
    const at = part.getBoundingClientRect();
    const [x, y] = [at.left + at.width / 2, at.top + at.height / 2];
    const points = [
      [x, at.top + 3],
      [x, at.bottom - 3],
      [at.left + 4, y],
      [at.right - 4, y],
      [x, y],
    ] as const;
    const hidden = points.filter(([left, top]) => {
      const met = document.elementFromPoint(left, top);
      return met === null || !part.contains(met);
    });
    if (hidden.length > 0) return `${hidden.length} of 5 points hidden`;
    return part.scrollWidth > part.clientWidth + 1 ? 'cut' : 'in sight';
  }, selector);

describe('a yes for a worker computer, in the window', () => {
  for (const [width, minutes, span] of [
    [390, 1_440, '24 hours'],
    [390, 1_439, '1439 minutes'],
    [1280, 1_440, '24 hours'],
  ] as const)
    it(`says ${span} on the button before anything is scrolled (${width})`, () =>
      scene.open({ width, height: 844, scheme: 'light' }, async (page, run) => {
        await run.goto(`/?minutes=${minutes}`);
        await page.waitForSelector(YES, { timeout: 15_000 });
        await settled(page);
        await run.shot(page, `${width}-${minutes}`);
        expect(await page.locator(YES).textContent()).toBe(`Allow for ${span} with passkey`);
        expect([await inSight(page, YES), await inSight(page, NO)]).toEqual(['in sight', 'in sight']);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
        ).toBe(true);
        expect(run.errors).toEqual([]);
        // The time that is chosen: once, for it is the same button at every width.
        if (width !== 390 || minutes !== 1_440) return;
        // The window takes no press on a card that has just come, nor on a button that has just moved, and this one was scrolled to.
        const four = page.getByRole('radio', { name: '4 hours', exact: true });
        await waitFor(async () => {
          await four.click();
          return (await four.getAttribute('aria-checked')) === 'true';
        }, '4 hours to be chosen');
        expect(await page.locator(YES).textContent()).toBe('Allow for 4 hours with passkey');
        expect(await inSight(page, YES)).toBe('in sight');
      }));
});
