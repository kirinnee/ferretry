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

/** The few parts of a browser page the pictures use (the browser library is the app package's, not this one's). */
interface Page {
  evaluate<T>(run: () => T): Promise<T>;
  viewportSize(): { width: number; height: number } | null;
  setViewportSize(size: { width: number; height: number }): Promise<void>;
}

/** The whole page in one picture: the window is made as tall as the page, so nothing below the first screen is left unpainted. */
const tall = async (
  run: { readonly shot: (page: never, name: string) => Promise<void> },
  page: Page & Parameters<typeof settled>[0],
  name: string,
): Promise<void> => {
  const height = await page.evaluate(() =>
    Math.ceil(Math.max(document.documentElement.scrollHeight, document.body.scrollHeight)),
  );
  const size = page.viewportSize();
  if (size !== null) await page.setViewportSize({ width: size.width, height: Math.min(height + 8, 6000) });
  await settled(page);
  await run.shot(page as never, name);
  if (size !== null) await page.setViewportSize(size);
};

describe('Time flame chart', () => {
  for (const width of WIDTHS)
    for (const look of LOOKS)
      it(`draws, filters and zooms at ${String(width)} px (${look.name})`, () =>
        scene.open({ width, scheme: look.scheme }, async (page, run) => {
          await run.goto(`/?${look.query}`);
          // every section starts closed: the chart is in the Timeline
          await page.locator('[data-fold="timeline"] [data-fold-toggle]').click();
          await page.waitForSelector('[data-flame]');
          await settled(page);
          const fits = () =>
            page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          expect(await fits()).toBe(0);
          // Added up is the first view
          await page.waitForSelector('[data-flame-whole]');
          await tall(run, page, `${String(width)}-${look.name}-added`);
          // the filter is one button, closed at first
          expect(await page.locator('[data-flame-filters]').count()).toBe(0);
          await page.locator('[data-flame-filter-button]').click();
          await settled(page);
          await tall(run, page, `${String(width)}-${look.name}-added-filter`);
          await page.locator('[data-flame-filter-button]').click();
          // in order: one tap away
          await page.locator('[data-segment="order"]').click();
          await settled(page);
          expect(await fits()).toBe(0);
          await tall(run, page, `${String(width)}-${look.name}-order`);
          // idle starts left out: the thin mark is there
          expect(await page.locator('.fy-fl-cut').count()).toBeGreaterThan(0);
          // a tap zooms to the bar, and the crumbs say where we are
          await page.locator('[data-frame]:not([data-folded])[data-frame*="/k:"]').nth(1).click();
          await settled(page);
          expect(await page.locator('[data-flame-crumbs] button').count()).toBeGreaterThan(1);
          await tall(run, page, `${String(width)}-${look.name}-zoom`);
          await page.locator('[data-flame-crumbs] button').first().click();
          // the Sankey: a section that starts closed; open, it reads the exact sum
          await page.locator('[data-fold="sankey"] [data-fold-toggle]').click();
          await page.waitForSelector('[data-sankey]');
          await settled(page);
          expect(await fits()).toBe(0);
          await tall(run, page, `${String(width)}-${look.name}-sankey`);
          if (width < 560) {
            await page.locator('[data-sankey] [data-segment="diagram"]').click();
            await settled(page);
            await tall(run, page, `${String(width)}-${look.name}-sankey-diagram`);
          }
          expect(run.errors).toEqual([]);
        }));

  for (const width of WIDTHS)
    for (const look of LOOKS)
      it(`draws the pack of six at ${String(width)} px (${look.name})`, () =>
        scene.open({ width, scheme: look.scheme }, async (page, run) => {
          await run.goto(`/?${look.query}`);
          await page.waitForSelector('[data-fold="timeline"]');
          await page.getByRole('radio', { name: 'Pack' }).click();
          await page.locator('[data-fold="lanes"] [data-fold-toggle]').click();
          await page.locator('[data-fold="table"] [data-fold-toggle]').click();
          await page.waitForSelector('[data-flame]');
          await page.waitForSelector('[data-pack-table]');
          await settled(page);
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
          ).toBe(0);
          // the chart fills its box: the drawing is as wide as the box it sits in (it was drawn at a fixed 640 once)
          const gaps = await page.evaluate(() =>
            [...document.querySelectorAll('[data-flame]')].map(box =>
              Math.abs(
                box.getBoundingClientRect().width - (box.querySelector('svg')?.getBoundingClientRect().width ?? 0),
              ),
            ),
          );
          expect(gaps.length).toBeGreaterThan(0);
          for (const gap of gaps) expect(gap).toBeLessThan(2);
          await tall(run, page, `pack-${String(width)}-${look.name}-added`);
          await page.locator('[data-fold="pack-sankey"] [data-fold-toggle]').click();
          await page.waitForSelector('[data-sankey]');
          await settled(page);
          await tall(run, page, `pack-${String(width)}-${look.name}-sankey`);
          if (width < 560) {
            await page.locator('[data-sankey] [data-segment="diagram"]').click();
            await settled(page);
            await tall(run, page, `pack-${String(width)}-${look.name}-sankey-diagram`);
          }
          expect(run.errors).toEqual([]);
        }));
});
