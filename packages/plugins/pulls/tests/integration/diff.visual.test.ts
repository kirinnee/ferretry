/**
 * THE FILES TAB in a real browser over fake data (`fixtures/diff-scene.tsx`): the tree and a split diff from 1024 px, one
 * unified column on a phone, nothing wider than the screen, and the rows a file with no patch shows.
 *
 * Set `FY_PULLS_DIFF_SHOTS_DIR` to keep `<viewport>-<theme>-<case>.png` (1280 and 390 wide, light and dark).
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { cells, settled, visualScene } from '@ferretry/app/testing/browser';
import type { Page } from 'playwright-core';

setDefaultTimeout(30_000);

// One pixel per CSS pixel: a phone-height scene stays a size a reviewer can read whole.
const scene = visualScene({
  entry: 'fixtures/diff-scene.tsx',
  from: import.meta.dir,
  shots: 'PULLS_DIFF',
  context: { deviceScaleFactor: 1 },
});
const shotsDir = process.env.FY_PULLS_DIFF_SHOTS_DIR ?? '';

const VARIANTS = [
  { name: '1280-light', width: 1_280, height: 900, phone: false, scheme: 'light' },
  { name: '1280-dark', width: 1_280, height: 900, phone: false, scheme: 'dark' },
  { name: '390-light', width: 390, height: 1_100, phone: true, scheme: 'light' },
  { name: '390-dark', width: 390, height: 1_100, phone: true, scheme: 'dark' },
] as const;
/** The sample: phone-light and desktop-dark; FY_VISUAL_GRID=full runs all four. Every case still runs in each cell. */
const CELLS = cells(VARIANTS);
const CASES = ['split', 'large', 'threads', 'viewed', 'bounded'] as const;

const load = async (tab: Page, origin: string, variant: (typeof VARIANTS)[number], which: string) => {
  await tab.goto(`${origin}/?theme=studio-${variant.scheme}&case=${which}`);
  await tab.waitForSelector('[data-pulls-files="ready"]');
  // On a phone the file list is behind a button; one scene opens it to show it.
  if (variant.phone && which === 'split') await tab.getByRole('button', { name: 'File list' }).click();
  await settled(tab);
};

describe('the Files tab', () => {
  for (const variant of CELLS) {
    const live = scene.page(variant);
    for (const which of CASES)
      it(`${variant.name} · ${which}: draws once, fits the screen and has the right view`, async () => {
        const { page: tab, run } = await live.get();
        const seen = run.errors.length;
        await load(tab, run.origin, variant, which);
        const treeShown = !variant.phone || which === 'split';
        const wide = await tab.evaluate(
          () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
        );
        expect(wide).toBe(false);
        expect(await tab.locator(`[data-diff-view="${variant.phone ? 'split' : 'unified'}"]`).count()).toBe(0);
        expect(await tab.locator(`[data-diff-view="${variant.phone ? 'unified' : 'split'}"]`).count()).toBeGreaterThan(
          0,
        );
        expect(await tab.locator('[data-file-tree]').count()).toBe(treeShown ? 1 : 0);
        if (which === 'large') expect(await tab.getByText('Too large or binary to show here.').count()).toBe(1);
        if (which === 'threads') expect(await tab.locator('[data-thread]').count()).toBe(2);
        if (which === 'viewed') expect(await tab.locator('[data-viewed="true"]').count()).toBe(2);
        if (which === 'bounded') {
          // 25 of 83 cards, the long line cut to a short row with its note, the hidden characters named.
          expect(await tab.locator('[data-diff-file]').count()).toBe(25);
          expect(await tab.locator('[data-files-more]').count()).toBe(1);
          expect(await tab.locator('[data-diff-cut]').count()).toBe(1);
          expect(await tab.locator('[data-diff-control]').count()).toBeGreaterThan(3);
          expect(await tab.locator('[data-diff-more]').count()).toBe(1);
          const tallest = await tab.evaluate(() =>
            Math.max(
              ...[...document.querySelectorAll('[data-diff-line]')].map(line => line.getBoundingClientRect().height),
            ),
          );
          expect(tallest).toBeLessThan(500);
        }
        if (which === 'large') {
          // A short path stays on one line: it is not split inside its name by the numbers beside it.
          const lines = await tab.evaluate(() => {
            const button = document.querySelector('[data-diff-file="data/fixtures.json"] header button');
            if (button === null) return -1;
            const range = document.createRange();
            range.selectNodeContents(button);
            return new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size;
          });
          expect(lines).toBe(1);
        }
        // Every card sits inside the scene, none is cut: the last one ends before the scene does.
        const cut = await tab.evaluate(() => {
          const end = document.querySelector('[data-scene]')?.getBoundingClientRect().bottom ?? 0;
          return [...document.querySelectorAll('[data-diff-file]')].some(
            card => card.getBoundingClientRect().bottom > end,
          );
        });
        expect(cut).toBe(false);
        if (shotsDir !== '') {
          // The shot is of a page exactly as tall as the scene: a browser does not paint what lies beyond a mobile
          // viewport, so a scene is shot in a viewport of its own height (nothing in it is sized by the viewport).
          // The page itself is as tall as the viewport (the app shell scrolls inside it), so the scene is what is measured.
          const height = await tab.evaluate(
            () => Math.ceil(document.querySelector('[data-scene]')?.getBoundingClientRect().bottom ?? 0) + 8,
          );
          await scene.open({ ...variant, height: Math.max(height, variant.height) }, async (whole, wholeRun) => {
            await load(whole, wholeRun.origin, variant, which);
            await wholeRun.shot(whole, `${variant.name}-${which}`);
          });
        }
        expect(run.errors.slice(seen)).toEqual([]);
      });
  }
});
