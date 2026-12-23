/**
 * THE RIG for the folding pages in a real browser: ONE scene (`../app/fixtures/folds-scene.tsx`, invented data, the real pages), the grid's
 * constants, and the checks both files make.
 *
 *   tests/integration/app/folds.visual.test.ts   BLOCKS: ONE page load, 390 light, all five pages under each other.
 *   tests/realworld/folds.visual.test.ts         the whole grid (every page x 390 and 1280 x light, dark, Paint), every assertion,
 *                                                pictures with `FY_FOLDS_SHOTS_DIR`: nightly (docs/standards/testing, "Moving a matrix").
 */
import { expect } from 'bun:test';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { settled, visualScene } from '@ferretry/app/testing/browser';

export const foldsScene = () =>
  visualScene({ entry: 'fixtures/folds-scene.tsx', from: join(import.meta.dir, '../app'), shots: 'FOLDS' });
export type FoldsScene = ReturnType<typeof foldsScene>;

export const LOOKS = [
  { name: 'light', query: 'theme=studio-light', scheme: 'light' },
  { name: 'dark', query: 'theme=studio-dark', scheme: 'dark' },
  { name: 'paint-watercolour', query: 'style=paint&palette=watercolour&mode=light', scheme: 'light' },
] as const;
export const PAGES = ['time', 'calls', 'pack', 'context', 'insights'] as const;
export const WIDTHS = [390, 1_280] as const;
// A window as tall as the page, so a picture is the whole page and nothing below the first screen goes unpainted.
export const TALL = { 390: 3_200, 1_280: 2_600 } as const;

/** How far the page runs sideways (0 = it does not). */
export const sideways = (page: Page): Promise<number> =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Every section heading on the page: whether it is open and how tall a tap on it is. */
export const toggles = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[data-fold-toggle]')].map(each => ({
      open: each.getAttribute('aria-expanded'),
      height: each.getBoundingClientRect().height,
    })),
  );

/** The text of every element of the Context panel that sticks out of it (its scope bar is allowed to). */
export const outsideContext = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const panel = (document.querySelector('[data-context-panel]') as HTMLElement).getBoundingClientRect();
    const out = [...document.querySelectorAll<HTMLElement>('[data-context-panel] *')].filter(el => {
      const box = el.getBoundingClientRect();
      return (
        el.closest('.ctx-scope') === null &&
        box.width > 1 &&
        box.height > 1 &&
        (box.right > panel.right + 1 || box.left < panel.left - 1)
      );
    });
    return out.map(el => (el.textContent ?? '').trim().slice(0, 30));
  });

/** One cell of the grid: a page, a width, a look: closed, then open, the menu, and what only one cell checks. Pictures when asked. */
export const foldsCell = (
  scene: FoldsScene,
  { name, width, look }: { name: (typeof PAGES)[number]; width: (typeof WIDTHS)[number]; look: (typeof LOOKS)[number] },
) =>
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
      const bottom = await page.evaluate(() => document.querySelector('main')?.getBoundingClientRect().bottom ?? 0);
      await page.setViewportSize({ width, height: Math.max(200, Math.ceil(bottom) + 8) });
      await settled(page);
    };
    expect(await sideways(page)).toBe(0);
    // Every heading is a button of at least 44 px, and every section starts closed.
    const heads = await toggles(page);
    expect(heads.length).toBeGreaterThan(1);
    for (const toggle of heads) {
      expect(toggle.open).toBe('false');
      expect(toggle.height).toBeGreaterThanOrEqual(44);
    }
    await crop();
    await run.shot(page, `${name}-${String(width)}-${look.name}-closed`);
    await page.locator('[data-fold-open-all]').click();
    await settled(page);
    expect(await sideways(page)).toBe(0);
    await crop();
    await run.shot(page, `${name}-${String(width)}-${look.name}-open`);
    // The Show or hide menu, open: a tick for every section, and it fits too.
    await page.locator('[data-fold-show]').click();
    await page.waitForSelector('[data-fold-menu]');
    await crop();
    expect(await sideways(page)).toBe(0);
    await run.shot(page, `${name}-${String(width)}-${look.name}-menu`);
    if (name === 'time' && width === 390 && look.name === 'light') {
      // Cool draws the ring and the tick list of the same kinds: nothing runs sideways, and the total says what is counted.
      await page.locator('[data-fold-show]').click();
      await page.locator('[data-segment="cool"]').click();
      await page.waitForSelector('[data-donut]');
      await settled(page);
      expect(await sideways(page)).toBe(0);
      expect(await page.locator('[data-donut-centre]').textContent()).toContain('counted');
      await crop();
      await run.shot(page, `${name}-${String(width)}-${look.name}-cool`);
    }
    if (name === 'context' && width === 390 && look.name === 'light') {
      // A citation shows its evidence in place, and Cool draws more on the same page: both must fit the phone.
      await page.locator('[data-fold-show]').click();
      expect(await outsideContext(page)).toEqual([]);
      await page.locator('[data-context-citation]').first().click();
      await page.waitForSelector('[data-context-evidence]');
      expect(await page.locator('[data-context-evidence]').textContent()).toContain('read again');
      expect(await outsideContext(page)).toEqual([]);
      await page.locator('[data-segment="cool"]').click();
      await page.waitForSelector('[data-donut]');
      await settled(page);
      expect(await outsideContext(page)).toEqual([]);
      expect(await sideways(page)).toBe(0);
    }
    expect(run.errors).toEqual([]);
  });
