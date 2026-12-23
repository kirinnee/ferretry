/**
 * A picture run: it runs in the nightly realworld tier or by hand, not on a pull request (so the browser-test cap stays):
 * `FY_CMDTREE_SHOTS_DIR=<dir> bun test --config=bunfig.realworld.toml --timeout 120000 packages/plugins/usage/tests/realworld/command-tree.visual.test.ts`
 * on a test server. What a unit test can prove (closed draws nothing, the filter keeps what is under a hit, the empty sentence) is in
 * tests/unit/app; the sideways check stays here.
 *
 * The Command tree on a phone and on a desktop, in Studio and in Paint with Watercolour, light and dark: nothing runs off the side, the tree opens, and the views and the filter work. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';
import type { Page } from 'playwright-core';

const scene = visualScene({ entry: 'fixtures/tree-scene.tsx', from: import.meta.dir, shots: 'CMDTREE' });
const LOOKS = [
  'studio-default-light',
  'studio-default-dark',
  'paint-watercolour-light',
  'paint-watercolour-dark',
] as const;
const SECTION = '[data-fold="command-tree"]';

const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const open = async (page: Page, run: { goto: (path: string) => Promise<void> }, query: string) => {
  await run.goto(`/?${query}`);
  await page.getByRole('radio', { name: 'Calls' }).click();
  await page.waitForSelector(SECTION);
  await settled(page);
};
const reveal = async (page: Page) => {
  await page.locator(`${SECTION} [data-fold-toggle]`).click();
  await page.waitForSelector('[data-command-tree]');
  await settled(page);
};
const dir = process.env.FY_CMDTREE_SHOTS_DIR;
/** A picture is never over 1,900 px on a side: a phone is drawn at 2x, a desktop at 1.5x, and a tall section is cut at the bottom. */
const MAX_PX = 1_900;
/** The page is as tall as a long section, so no row is clipped by the window (the app scrolls inside it). */
const TALL = 2_400;
const SCALE = { 390: 1, 1280: 1.5 } as const;
const picture = async (page: Page, name: string, scale: number) => {
  if (dir === undefined) return;
  const rect = await page.locator(SECTION).evaluate(el => {
    const box = el.getBoundingClientRect();
    return { x: box.left + window.scrollX, y: box.top + window.scrollY, width: box.width, height: box.height };
  });
  const clip = { ...rect, width: Math.min(rect.width, MAX_PX / scale), height: Math.min(rect.height, MAX_PX / scale) };
  await page.screenshot({ path: `${dir}/${name}.png`, clip, fullPage: true });
};

for (const width of [390, 1280] as const)
  describe(`Command tree (${width})`, () => {
    const scale = SCALE[width];
    const context = { context: { deviceScaleFactor: scale } };
    for (const look of LOOKS)
      it(`closed, open, three levels, by program, a filter, and empty (${look})`, () =>
        scene.open(
          { width, scheme: look.endsWith('dark') ? 'dark' : 'light', height: TALL },
          async (page, run) => {
            const name = (state: string) => `${width}-${look}-${state}`;
            await open(page, run, `scene=more&look=${look}`);
            await picture(page, name('1-closed'), scale);
            expect(await page.locator('[data-command-tree]').count()).toBe(0);
            await reveal(page);
            expect(await sideways(page)).toBe(0);
            await picture(page, name('2-biggest-open'), scale);
            await page.locator('[data-tree-row="typecheck|direnv"] button').click();
            await page.locator('[data-tree-row="typecheck|direnv>bash"] button').click();
            await page.locator('[data-tree-row="typecheck|direnv>bash>nix"] button').click();
            await settled(page);
            expect(await sideways(page)).toBe(0);
            await picture(page, name('3-three-levels'), scale);
            await page.locator('[data-tree-row="typecheck|direnv>bash#more"] button').click();
            await settled(page);
            await picture(page, name('4-more-open'), scale);
            await page.getByRole('radio', { name: 'By program' }).click();
            await page.locator('[data-tree-row="word:bun"] button').click();
            await settled(page);
            expect(await sideways(page)).toBe(0);
            await picture(page, name('5-by-program'), scale);
            await page.getByRole('radio', { name: 'By kind of work' }).click();
            await page.locator('[data-tree-filter-toggle]').click();
            await page.locator('[data-tree-filter] button:has-text("Type checks")').click();
            await settled(page);
            await picture(page, name('6-filter-kind'), scale);
            await page.locator('[data-tree-filter] button:has-text("Type checks")').click();
            await page.locator('[data-tree-filter] input').fill('nix');
            await settled(page);
            expect(await sideways(page)).toBe(0);
            await picture(page, name('7-filter-program'), scale);
            // what runs UNDER the hit stays: nix was opened above, so bun under it is in the table
            expect(await page.locator('[data-tree-row="typecheck|direnv>bash>nix>bun"]').count()).toBe(1);
            await page.locator('[data-tree-filter] input').fill('');
            await page.getByRole('radio', { name: 'By processor' }).click();
            await settled(page);
            expect(await sideways(page)).toBe(0);
            await picture(page, name('9-by-processor'), scale);
            expect(run.errors).toEqual([]);
          },
          context,
        ));
    it('says "measured from now on" when there is nothing yet', () =>
      scene.open(
        { width, scheme: 'light', height: TALL },
        async (page, run) => {
          await open(page, run, 'scene=empty');
          await reveal(page);
          expect(await page.locator('[data-tree-say]').textContent()).toContain('Measured from now on.');
          expect(await sideways(page)).toBe(0);
          await picture(page, `${width}-studio-default-light-8-empty`, scale);
          expect(run.errors).toEqual([]);
        },
        context,
      ));
  });
