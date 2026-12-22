/**
 * THE REVIEW THREADS in a real browser over fake data (`fixtures/threads-scene.tsx`): an open thread under its row, a
 * resolved one collapsed, the outdated list, and no sideways scroll at phone width.
 *
 * Set `FY_THREADS_SHOTS_DIR` to keep `<viewport>-<theme>.png`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { cells, sharedChromium, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(30_000);

const visual = visualScene({ entry: 'fixtures/threads-scene.tsx', from: import.meta.dir, shots: 'THREADS' });

const shotsDir = process.env.FY_THREADS_SHOTS_DIR ?? '';

const VARIANTS = [
  { name: '1280-light', width: 1_280, phone: false, scheme: 'light' },
  { name: '1280-dark', width: 1_280, phone: false, scheme: 'dark' },
  { name: '390-light', width: 390, phone: true, scheme: 'light' },
  { name: '390-dark', width: 390, phone: true, scheme: 'dark' },
] as const;
/** The sample: phone-light and desktop-dark. FY_VISUAL_GRID=full runs every cell. Every state still runs in each. */
const CELLS = cells(VARIANTS);

describe('the review threads', () => {
  for (const variant of CELLS) {
    it(`${variant.name}: a thread under its row, the resolved one collapsed, the outdated list, no sideways scroll`, async () => {
      const context = await (await sharedChromium()).newContext({
        viewport: { width: variant.width, height: 900 },
        deviceScaleFactor: variant.phone ? 2 : 1,
        hasTouch: variant.phone,
        isMobile: variant.phone,
        colorScheme: variant.scheme,
      });
      const origin = visual.origin();
      await context.route('**/*', async route =>
        new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
      );
      const tab = await context.newPage();
      const problems: string[] = [];
      tab.on('pageerror', error => problems.push(error.message));
      try {
        await tab.goto(`${origin}/?theme=studio-${variant.scheme}`);
        await tab.waitForSelector('[data-scene-ready] [data-thread]');
        const open = tab.locator('[data-thread="T1"]');
        const done = tab.locator('[data-thread="T2"]');
        expect(await open.evaluate(element => (element as HTMLDetailsElement).open)).toBe(true);
        expect(await done.evaluate(element => (element as HTMLDetailsElement).open)).toBe(false);
        // The open thread sits inside the diff, under the `entries` row.
        expect(await tab.locator('[data-diff] [data-line-threads="src/a.ts:right:11"]').count()).toBe(1);
        expect(await tab.locator('[data-outdated-group="outdated"] [data-thread="T3"]').count()).toBe(1);
        const overflow = await tab.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow, 'no sideways scroll').toBeLessThanOrEqual(0);
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${variant.name}.png`), fullPage: true });
        expect(problems).toEqual([]);
      } finally {
        await context.close();
      }
    });
  }
});
