/** The newer-version line of the spec tab on the REAL item page: it stays in view while the page is scrolled. `FY_ITEM_PAGE_SHOTS_DIR` keeps the pictures. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/item-page-scene.tsx', from: import.meta.dir, shots: 'ITEM_PAGE' });
const CELLS = [390, 1280].flatMap(width => (['light', 'dark'] as const).map(scheme => ({ width, scheme })));

describe('the spec tab on the item page', () => {
  for (const cell of CELLS) {
    const name = `${cell.width}-${cell.scheme}`;
    it(`keeps the newer-version line in view while scrolled, and no Approve under it (${name})`, () =>
      scene.open(cell, async (page, run) => {
        await run.goto(`/?theme=studio-${cell.scheme}&newer=1`);
        await page.click('[data-item-tab="spec"]');
        await page.waitForSelector('[data-item-work="spec"]');
        await run.shot(page, `page-spec-${name}`);
        await page.waitForSelector('[data-newer="3"]');
        await settled(page);
        expect(await page.locator('.fy-work-approve button').count()).toBe(0);
        const top0 = await page.locator('[data-newer]').evaluate(node => Math.round(node.getBoundingClientRect().top));
        await page.evaluate(() => window.scrollTo(0, 700));
        await page.evaluate(() => document.querySelector('[data-item-work]')?.scrollIntoView({ block: 'center' }));
        await settled(page);
        const scrolled = await page.evaluate(() => Math.round(window.scrollY));
        const line = await page.locator('[data-newer]').evaluate(node => {
          const box = node.getBoundingClientRect();
          return { top: Math.round(box.top), bottom: Math.round(box.bottom), height: window.innerHeight };
        });
        await run.shot(page, `page-newer-scrolled-${name}`);
        expect(scrolled, 'the page really scrolled').toBeGreaterThan(200);
        expect(line.top, `the line was at ${top0}px, scrolled ${scrolled}px, and is at ${line.top}px`).toBeGreaterThanOrEqual(0);
        expect(line.bottom).toBeLessThanOrEqual(line.height);
        expect(run.errors).toEqual([]);
      }));
  }
});
