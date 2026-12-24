/**
 * The spec and the cards of an item in a real browser, on a phone and a laptop, light and dark: the text and what changed, the Approve a thumb can
 * hit, the newer-version line that stays above, and the lanes of the cards. `FY_ITEM_WORK_SHOTS_DIR` keeps the pictures.
 */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/item-work-scene.tsx', from: import.meta.dir, shots: 'ITEM_WORK' });
const CELLS = [390, 1280].flatMap(width => (['light', 'dark'] as const).map(scheme => ({ width, scheme })));

describe('an item’s spec and cards', () => {
  for (const cell of CELLS) {
    const name = `${cell.width}-${cell.scheme}`;
    it(`draws the spec with what changed and an Approve (${name})`, () =>
      scene.open(cell, async (page, run) => {
        await run.goto(`/?theme=studio-${cell.scheme}&scene=spec`);
        await page.waitForSelector('[data-item-work="spec"] .fy-work-approve button');
        await page.waitForSelector('[data-since="1"]');
        await settled(page);
        const text = await page.locator('[data-item-work="spec"]').innerText();
        expect(text).toContain('Changed since you last read it here (version 1)');
        expect(text).toContain('Whistle (new)');
        expect(text).toContain('Handle (removed)');
        const approve = await page.locator('.fy-work-approve button').boundingBox();
        expect(approve?.height ?? 0).toBeGreaterThanOrEqual(cell.width < 700 ? 44 : 24);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        await run.shot(page, `spec-${name}`);
        expect(run.errors).toEqual([]);
      }));

    it(`says first time when nothing was read here (${name})`, () =>
      scene.open(cell, async (page, run) => {
        await run.goto(`/?theme=studio-${cell.scheme}&scene=first`);
        await page.waitForSelector('[data-first]');
        await settled(page);
        await run.shot(page, `first-${name}`);
        expect(run.errors).toEqual([]);
      }));

    it(`announces a newer version above and keeps the text and no Approve (${name})`, () =>
      scene.open(cell, async (page, run) => {
        await run.goto(`/?theme=studio-${cell.scheme}&scene=newer`);
        await page.waitForSelector('[data-newer="3"]');
        await settled(page);
        expect(await page.locator('.fy-work-approve button').count()).toBe(0);
        expect(await page.locator('[data-item-work="spec"]').innerText()).toContain('A short whistle');
        await run.shot(page, `newer-${name}`);
        await page.locator('[data-newer] button').click();
        await page.waitForSelector('.fy-work-approve button');
        expect(await page.locator('[data-item-work="spec"]').innerText()).toContain('A long whistle');
        await run.shot(page, `newer-read-${name}`);
        expect(run.errors).toEqual([]);
      }));

    it(`draws the task and its children in their lanes (${name})`, () =>
      scene.open(cell, async (page, run) => {
        await run.goto(`/?theme=studio-${cell.scheme}&scene=cards`);
        await page.waitForSelector('[data-embed-board="F1"] [data-task], [data-embed-board="F1"]');
        await settled(page);
        const text = await page.locator('[data-item-work="cards"]').innerText();
        for (const word of ['Square lid', 'Wooden handle', 'Whistle']) expect(text).toContain(word);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        await run.shot(page, `cards-${name}`);
        expect(run.errors).toEqual([]);
      }));
  }
});
