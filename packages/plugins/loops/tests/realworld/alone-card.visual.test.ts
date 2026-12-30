/**
 * THE QUIET LINE OF A WATCH ITS FERRET STARTED FOR ITSELF, in a real browser at 390 and 1280 (dark and light): the line says what it runs, how often and until
 * when, in one block, with one Stop button 44 px high that stays inside the window; a press stops it. Set FY_ALONE_CARD_SHOTS_DIR to keep pictures.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);
const scene = visualScene({ entry: './fixtures/alone-card-scene.tsx', from: import.meta.dir, shots: 'ALONE_CARD' });

describe('the quiet line in a real browser', () => {
  for (const scheme of ['dark', 'light'] as const)
    for (const width of [390, 1280])
      for (const long of [false, true])
        it(`${scheme} ${width}${long ? ' with a long command' : ''}: one line, Stop inside the window`, () =>
          scene.open({ width, height: 700, scheme }, async (page, run) => {
            await run.goto(`/?theme=studio-${scheme}${long ? '&long=1' : ''}`);
            await page.waitForSelector('[data-ask-stop]', { timeout: 60_000 });
            await settled(page);
            const line = (await page.locator('[data-alone-line]').textContent()) ?? '';
            expect(line).toContain('started on its own');
            expect(line).toContain('every 5 minutes');
            const box = await page.locator('[data-ask-stop]').boundingBox();
            // A finger needs 44 px on a phone; at a desk the shared button is its own size.
            if (width < 600) expect(box?.height ?? 0, '44 px to touch').toBeGreaterThanOrEqual(44);
            expect((box?.x ?? 0) + (box?.width ?? 0), 'inside the window').toBeLessThanOrEqual(width);
            const scroll = await page.evaluate(() => document.documentElement.scrollWidth);
            expect(scroll, 'no sideways scroll').toBeLessThanOrEqual(width);
            await run.shot(page, `${scheme}-${width}${long ? '-long' : ''}`);
            if (!long && scheme === 'dark' && width === 390) {
              await page.click('[data-ask-stop]');
              await page.waitForSelector('[data-settled="stopped"]');
              await run.shot(page, 'stopped-390');
            }
            expect(run.errors).toEqual([]);
          }));

  for (const scheme of ['dark', 'light'] as const)
    for (const width of [390, 1280])
      it(`${scheme} ${width}: the page of its task says what it looks at, and one press stops it`, () =>
        scene.open({ width, height: 700, scheme }, async (page, run) => {
          await run.goto(`/?theme=studio-${scheme}&long=1&place=task`);
          await page.waitForSelector('[data-watch-stop]', { timeout: 60_000 });
          await settled(page);
          const box = await page.locator('[data-watch-stop]').boundingBox();
          if (width < 600) expect(box?.height ?? 0, '44 px to touch').toBeGreaterThanOrEqual(44);
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
          await run.shot(page, `task-${scheme}-${width}`);
          await page.click('[data-watch-stop]');
          await page.waitForSelector('[data-task-watch][data-state="stopped"]');
          expect(await page.locator('[data-watch-stop]').count()).toBe(0);
          expect(run.errors).toEqual([]);
        }));

  for (const width of [390, 1280])
    for (const as of ['page', 'refused', 'looks', 'unread'] as const)
      it(`${width}: the page of its task, ${as}`, () =>
        scene.open({ width, height: 700, scheme: 'light' }, async (page, run) => {
          await run.goto(`/?theme=studio-light&place=task&as=${as}`);
          await page.waitForSelector('[data-task-watch]', { timeout: 60_000 });
          const stop = page.locator('[data-watch-stop]');
          expect(await stop.count(), 'Stop for whoever may').toBe(as === 'looks' ? 0 : 1);
          if (as === 'refused' || as === 'unread') await stop.click();
          if (as === 'refused') await page.waitForSelector('[data-refused]');
          if (as === 'unread') await page.waitForSelector('[data-task-watch][data-state="unreadable"]');
          await settled(page);
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
          await run.shot(page, `task-${as}-${width}`);
          expect(run.errors).toEqual([]);
        }));
});
