/**
 * A picture run: it runs in the nightly realworld tier or by hand, not on a pull request (so the browser-test cap stays):
 * `FY_PACKTREE_SHOTS_DIR=<dir> bun test --config=bunfig.realworld.toml --timeout 120000 packages/plugins/usage/tests/realworld/pack-command-tree.visual.test.ts`
 * on a test server. What a unit test can prove (closed reads nothing, open reads once, the missing line) is in tests/unit/app.
 *
 * The pack page's Command tree section, open, on a phone and on a desktop, in Studio light and in Paint with Watercolour dark:
 * nothing runs off the side, and the tree and the line over it are drawn.
 */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';
import type { Page } from 'playwright-core';

const scene = visualScene({ entry: 'fixtures/time-scene.tsx', from: import.meta.dir, shots: 'PACKTREE' });
const LOOKS = [
  { name: 'studio-light', query: 'theme=studio-light', scheme: 'light' as const },
  { name: 'paint-watercolour-dark', query: 'look=paint-watercolour-dark', scheme: 'dark' as const },
];
const SECTION = '[data-fold="pack-command-tree"]';
const dir = process.env.FY_PACKTREE_SHOTS_DIR;
/** A picture is never over 1,900 px on a side: a desktop is drawn at 1.5x, a phone at 1x, and a tall section is cut at the bottom. */
const MAX_PX = 1_900;
const TALL = 2_400;
const SCALE = { 390: 1, 1280: 1.5 } as const;

/** The section as it is on the page, cut at 1,900 px, to `<dir>/<name>.png` (only when a directory was asked for). */
const picture = async (page: Page, name: string, scale: number) => {
  if (dir === undefined) return;
  const rect = await page.locator(SECTION).evaluate(el => {
    const box = el.getBoundingClientRect();
    return { x: box.left + window.scrollX, y: box.top + window.scrollY, width: box.width, height: box.height };
  });
  const clip = { ...rect, width: Math.min(rect.width, MAX_PX / scale), height: Math.min(rect.height, MAX_PX / scale) };
  await page.screenshot({ path: `${dir}/${name}.png`, clip, fullPage: true });
};

const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const openTree = async (page: Page) => {
  await page.getByRole('radio', { name: 'Pack' }).click();
  await page.waitForSelector(SECTION);
  await settled(page);
  expect(await page.locator('[data-pack-tree]').count()).toBe(0); // closed: nothing is mounted
  await page.locator(`${SECTION} [data-fold-toggle]`).click();
  await page.waitForSelector('[data-command-tree]');
  await settled(page);
  expect(await sideways(page)).toBe(0);
};

for (const width of [390, 1280] as const)
  describe(`Command tree over the pack (${width})`, () => {
    const scale = SCALE[width];
    for (const look of LOOKS)
      it(`closed reads nothing, open draws the tree (${look.name})`, () =>
        scene.open(
          { width, scheme: look.scheme, height: TALL },
          async (page, run) => {
            await run.goto(`/?${look.query}`);
            await page.waitForSelector('[data-fold="timeline"]');
            await openTree(page);
            expect(await page.locator('[data-pack-tree-missing]').count()).toBe(0); // everything was read: no line over the tree
            await picture(page, `${width}-${look.name}-open`, scale);
            expect(run.errors).toEqual([]);
          },
          { context: { deviceScaleFactor: scale } },
        ));
  });

describe('Command tree over the pack, with ferrets that have no readings', () => {
  for (const width of [390, 1280] as const)
    it(`an older pack with no numbers says it once, in the pack's words (${width})`, () =>
      scene.open(
        { width, scheme: 'light', height: TALL },
        async (page, run) => {
          await run.goto('/?theme=studio-light&packtree=none');
          await page.waitForSelector('[data-fold="timeline"]');
          await page.getByRole('radio', { name: 'Pack' }).click();
          await page.waitForSelector(SECTION);
          await page.locator(`${SECTION} [data-fold-toggle]`).click();
          await page.waitForSelector('[data-tree-say]');
          await settled(page);
          expect(await sideways(page)).toBe(0);
          expect(await page.locator('[data-tree-say]').textContent()).toBe(
            'Nothing was measured for these ferrets. Commands are measured while they run, so older ones have no numbers.',
          );
          expect(await page.locator('[data-pack-tree-missing]').count()).toBe(0);
          expect(await page.locator(SECTION).textContent()).not.toContain('this ferret');
          await picture(page, `${width}-studio-light-none`, SCALE[width]);
          expect(run.errors).toEqual([]);
        },
        { context: { deviceScaleFactor: SCALE[width] } },
      ));

  it('says so in one line over the tree', () =>
    scene.open(
      { width: 1_280, scheme: 'light', height: TALL },
      async (page, run) => {
        await run.goto('/?theme=studio-light&packtree=missing');
        await page.waitForSelector('[data-fold="timeline"]');
        await openTree(page);
        expect(await page.locator('[data-pack-tree-missing]').textContent()).toBe('2 ferrets have no readings.');
        await picture(page, '1280-studio-light-missing', SCALE[1_280]);
        expect(run.errors).toEqual([]);
      },
      { context: { deviceScaleFactor: SCALE[1_280] } },
    ));
});
