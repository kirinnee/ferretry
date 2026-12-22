/**
 * The Time page's flame chart in a real browser, over an invented busy ferret: it fits the pane (no sideways scroll), the filters cut
 * time out and leave a mark, "Added up" draws, and a tap zooms. Set `FY_TIME_SHOTS_DIR` to keep `<width>-<look>-<step>.png`.
 */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/time-scene.tsx', from: import.meta.dir, shots: 'TIME' });

const LOOKS = [
  { name: 'studio-light', query: 'theme=studio-light', scheme: 'light' as const },
  { name: 'studio-dark', query: 'theme=studio-dark', scheme: 'dark' as const },
  { name: 'paint-watercolour-light', query: 'look=paint-watercolour-light', scheme: 'light' as const },
  { name: 'paint-watercolour-dark', query: 'look=paint-watercolour-dark', scheme: 'dark' as const },
];
const WIDTHS = [390, 1280];

describe('Time flame chart', () => {
  for (const width of WIDTHS)
    for (const look of LOOKS)
      it(`draws, filters and zooms at ${String(width)} px (${look.name})`, () =>
        scene.open({ width, scheme: look.scheme }, async (page, run) => {
          await run.goto(`/?${look.query}`);
          await page.waitForSelector('[data-flame]');
          await settled(page);
          const fits = () =>
            page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          expect(await fits()).toBe(0);
          if (process.env.FY_TIME_DEBUG === '1')
            console.log(
              'DEBUG',
              width,
              look.name,
              JSON.stringify(
                await page.evaluate(() => {
                  const box = (selector: string) => {
                    const element = document.querySelector(selector);
                    const rect = element?.getBoundingClientRect();
                    return rect === undefined
                      ? null
                      : [Math.round(rect.x), Math.round(rect.y), Math.round(rect.width), Math.round(rect.height)];
                  };
                  return {
                    page: [document.documentElement.scrollWidth, document.documentElement.scrollHeight],
                    flame: box('[data-flame]'),
                    svg: box('[data-flame] svg'),
                    filters: box('[data-flame-filters]'),
                    bar: box('.fy-fl-bar'),
                    frames: document.querySelectorAll('[data-frame]').length,
                    html: document.querySelector('[data-flame]')?.outerHTML.slice(0, 400),
                  };
                }),
              ),
            );
          await run.shot(page, `${String(width)}-${look.name}-order`, { fullPage: true });
          // idle starts left out: the thin mark is there
          expect(await page.locator('.fy-fl-cut').count()).toBeGreaterThan(0);
          // a filter: leave out waiting for CI
          await page.locator('[data-flame-kind="ci"]').click();
          await settled(page);
          await run.shot(page, `${String(width)}-${look.name}-no-ci`, { fullPage: true });
          // a tap zooms to the frame, and the crumbs say where we are
          await page.locator('[data-frame]').nth(3).click();
          await settled(page);
          expect(await page.locator('[data-flame-crumbs] button').count()).toBeGreaterThan(1);
          await run.shot(page, `${String(width)}-${look.name}-zoom`, { fullPage: true });
          await page.locator('[data-flame-crumbs] button').first().click();
          // the exact sum
          await page.locator('[data-segment="added"]').click();
          await page.waitForSelector('[data-flame-whole]');
          await settled(page);
          expect(await fits()).toBe(0);
          await run.shot(page, `${String(width)}-${look.name}-added`, { fullPage: true });
          expect(run.errors).toEqual([]);
        }));
});
