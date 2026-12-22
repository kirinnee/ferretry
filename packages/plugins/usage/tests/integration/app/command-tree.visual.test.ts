/** The Command tree on a phone and on a desktop, in Studio and in Paint with Watercolour, light and dark: nothing runs off the side, the tree opens, and the views and the filter work. */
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
const picture = async (page: Page, name: string) => {
  if (dir === undefined) return;
  await page.locator(SECTION).screenshot({ path: `${dir}/${name}.png` });
};

for (const width of [390, 1_280])
  describe(`Command tree (${width})`, () => {
    for (const look of LOOKS)
      it(`closed, open, three levels, by program, a filter, and empty (${look})`, () =>
        scene.open({ width, scheme: look.endsWith('dark') ? 'dark' : 'light' }, async (page, run) => {
          const name = (state: string) => `${width}-${look}-${state}`;
          await open(page, run, `scene=more&look=${look}`);
          await picture(page, name('1-closed'));
          expect(await page.locator('[data-command-tree]').count()).toBe(0);
          await reveal(page);
          expect(await sideways(page)).toBe(0);
          await picture(page, name('2-biggest-open'));
          await page.locator('[data-tree-row="typecheck|direnv"] button').click();
          await page.locator('[data-tree-row="typecheck|direnv>bash"] button').click();
          await page.locator('[data-tree-row="typecheck|direnv>bash>nix"] button').click();
          await settled(page);
          expect(await sideways(page)).toBe(0);
          await picture(page, name('3-three-levels'));
          await page.locator('[data-tree-row="typecheck|direnv>bash#more"] button').click();
          await settled(page);
          await picture(page, name('4-more-open'));
          await page.getByRole('radio', { name: 'By program' }).click();
          await page.locator('[data-tree-row="word:bun"] button').click();
          await settled(page);
          expect(await sideways(page)).toBe(0);
          await picture(page, name('5-by-program'));
          await page.getByRole('radio', { name: 'By kind of work' }).click();
          await page.locator('[data-tree-filter] button:has-text("Tests")').click();
          await settled(page);
          await picture(page, name('6-filter-kind'));
          await page.locator('[data-tree-filter] button:has-text("Tests")').click();
          await page.locator('[data-tree-filter] input').fill('nix');
          await settled(page);
          expect(await sideways(page)).toBe(0);
          await picture(page, name('7-filter-program'));
          expect(run.errors).toEqual([]);
        }));
    it('says "measured from now on" when there is nothing yet', () =>
      scene.open({ width, scheme: 'light' }, async (page, run) => {
        await open(page, run, 'scene=empty');
        await reveal(page);
        expect(await page.locator('[data-tree-say]').textContent()).toContain('Measured from now on.');
        expect(await sideways(page)).toBe(0);
        await picture(page, `${width}-studio-default-light-8-empty`);
        expect(run.errors).toEqual([]);
      }));
  });
