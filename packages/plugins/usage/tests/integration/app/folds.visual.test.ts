/**
 * The folding pages (Time, Calls, Pack, Context, Insights) in a real browser, over invented data: closed at first, then every
 * section open, at a phone and at a desk width, in light and dark and in the Paint style with Watercolour colours. Each cell checks
 * that nothing runs sideways and that a heading is a tap target of at least 44 px; set `FY_FOLDS_SHOTS_DIR` to keep the pictures.
 */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/folds-scene.tsx', from: import.meta.dir, shots: 'FOLDS' });

const LOOKS = [
  { name: 'light', query: 'theme=studio-light', scheme: 'light' },
  { name: 'dark', query: 'theme=studio-dark', scheme: 'dark' },
  { name: 'paint-watercolour', query: 'style=paint&palette=watercolour&mode=light', scheme: 'light' },
] as const;
const PAGES = ['time', 'calls', 'pack', 'context', 'insights'] as const;
const WIDTHS = [390, 1_280] as const;
// A window as tall as the page, so a picture is the whole page and nothing below the first screen goes unpainted.
const TALL = { 390: 3_200, 1_280: 2_600 } as const;

for (const width of WIDTHS)
  for (const look of LOOKS)
    describe(`folding pages, ${String(width)} px, ${look.name}`, () => {
      for (const name of PAGES)
        it(`${name}: closed, then open, and it fits`, () =>
          scene.open({ width, height: TALL[width], scheme: look.scheme }, async (page, run) => {
            await run.goto(`/?page=${name === 'calls' || name === 'pack' ? 'time' : name}&${look.query}`);
            if (name === 'calls' || name === 'pack') {
              await page.waitForSelector('[data-time-panel]');
              await page.getByRole('radio', { name: name === 'calls' ? 'Calls' : 'Pack' }).click();
            }
            await page.waitForSelector('[data-fold-controls]');
            await settled(page);
            // The window is as tall as the page can get; the picture is cropped to the content by shrinking it to fit.
            const crop = async () => {
              await page.setViewportSize({ width, height: TALL[width] });
              const bottom = await page.evaluate(
                () => document.querySelector('main')?.getBoundingClientRect().bottom ?? 0,
              );
              await page.setViewportSize({ width, height: Math.max(200, Math.ceil(bottom) + 8) });
              await settled(page);
            };
            const sideways = () =>
              page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
            expect(await sideways()).toBe(0);
            // Every heading is a button of at least 44 px, and every section starts closed.
            const toggles = await page.evaluate(() =>
              [...document.querySelectorAll<HTMLElement>('[data-fold-toggle]')].map(each => ({
                open: each.getAttribute('aria-expanded'),
                height: each.getBoundingClientRect().height,
              })),
            );
            expect(toggles.length).toBeGreaterThan(1);
            for (const toggle of toggles) {
              expect(toggle.open).toBe('false');
              expect(toggle.height).toBeGreaterThanOrEqual(44);
            }
            await crop();
            await run.shot(page, `${name}-${String(width)}-${look.name}-closed`);
            await page.locator('[data-fold-open-all]').click();
            await settled(page);
            expect(await sideways()).toBe(0);
            await crop();
            await run.shot(page, `${name}-${String(width)}-${look.name}-open`);
            // The Show or hide menu, open: a tick for every section, and it fits too.
            await page.locator('[data-fold-show]').click();
            await page.waitForSelector('[data-fold-menu]');
            await crop();
            expect(await sideways()).toBe(0);
            await run.shot(page, `${name}-${String(width)}-${look.name}-menu`);
            expect(run.errors).toEqual([]);
          }));
    });
