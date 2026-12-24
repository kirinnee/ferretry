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
        // The page scrolls where the app scrolls it: the nearest scrolling ancestor of the tab, else the window.
        const moved = await page.evaluate(() => {
          let node: HTMLElement | null = document.querySelector('[data-item-work]');
          while (node !== null && node !== document.body) {
            const style = getComputedStyle(node);
            if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 50) break;
            node = node.parentElement;
          }
          const box = node === null || node === document.body ? null : node;
          if (box === null) window.scrollTo(0, 900);
          else box.scrollTop = 900;
          const from = box === null ? 0 : box.getBoundingClientRect().top;
          return { scrolled: Math.round(box === null ? window.scrollY : box.scrollTop), from: Math.round(from), inner: box !== null };
        });
        await settled(page);
        const scrolled = moved.scrolled;
        const line = await page.locator('[data-newer]').evaluate(node => {
          const box = node.getBoundingClientRect();
          return { top: Math.round(box.top), bottom: Math.round(box.bottom), height: window.innerHeight };
        });
        await run.shot(page, `page-newer-scrolled-${name}`);
        expect(scrolled, 'the page really scrolled').toBeGreaterThan(200);
        expect(line.top, `the line was at ${top0}px, scrolled ${scrolled}px (${moved.inner ? 'inner scroller' : 'window'}, top ${moved.from}px), and is at ${line.top}px`).toBeGreaterThanOrEqual(moved.from);
        expect(line.top, 'the line sits at the top of what scrolls').toBeLessThanOrEqual(moved.from + 12);
        expect(line.bottom).toBeLessThanOrEqual(line.height);
        expect(run.errors).toEqual([]);
      }));
  }
});
