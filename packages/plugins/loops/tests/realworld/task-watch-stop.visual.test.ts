/**
 * STOP WHERE A WATCH STANDS, in a real browser at 390 and 1280 (dark and light): the page of its task says what the watch looks at and has one Stop button,
 * 44 px high on a phone, inside the window; a press stops it. Set FY_TASK_WATCH_STOP_SHOTS_DIR to keep pictures.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);
const scene = visualScene({
  entry: './fixtures/task-watch-stop-scene.tsx',
  from: import.meta.dir,
  shots: 'TASK_WATCH_STOP',
});

describe('Stop on the page of a task, in a real browser', () => {
  for (const scheme of ['dark', 'light'] as const)
    for (const width of [390, 1280])
      it(`${scheme} ${width}: the page of its task says what it looks at, and one press stops it`, () =>
        scene.open({ width, height: 700, scheme }, async (page, run) => {
          await run.goto(`/?theme=studio-${scheme}&long=1`);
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
          await run.goto(`/?theme=studio-light&as=${as}`);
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
