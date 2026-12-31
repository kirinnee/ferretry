/**
 * A ROW OF MANY TABS SCROLLS, in a real browser over the REAL app: sixteen short pages on an item. The row is moved by the wheel, by a drag and
 * by an arrow at an end that is drawn only while more tabs wait beyond that end; the page on show is always scrolled into sight; no name is cut
 * with dots.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);

const scene = visualScene({
  entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'MENU_LIST',
});

describe('a row of many tabs', () => {
  for (const cell of [
    { width: 1280, height: 800, mode: 'light', theme: 'studio-light' },
    { width: 390, height: 844, mode: 'dark', theme: 'studio-dark' },
  ] as const)
    it(`${String(cell.width)} ${cell.mode}: the row scrolls, arrows stand only where more waits, the chosen tab is in sight, no dots`, async () => {
      await scene.open({ width: cell.width, height: cell.height, mode: cell.mode }, async (page, run) => {
        await run.goto(`/d/ws/agenda/zoe/A1?asks=1&cards=cards-tabs&theme=${cell.theme}`);
        await page.waitForSelector('.fy-item', { timeout: 20_000 });
        console.log('TABDBG', await page.evaluate(() => JSON.stringify({ tabs: document.querySelectorAll('.kt-page-tabs').length, lists: document.querySelectorAll('.kt-page-tabs__list').length, inItem: document.querySelectorAll('.fy-item .kt-page-tabs__list').length, names: [...document.querySelectorAll('.kt-page-tab__name')].map(each => each.textContent).slice(0, 5), item: (document.querySelector('.fy-item')?.className ?? '') })));
        await page.waitForSelector('.fy-item .kt-page-tabs__list');
        await settled(page, { within: 30_000 });
        const read = () =>
          page.evaluate(() => {
            const list = document.querySelector<HTMLElement>('.fy-item .kt-page-tabs__list');
            const arrow = (end: string) => document.querySelector(`.fy-item [data-page-tabs-arrow="${end}"]`) !== null;
            const names = [...document.querySelectorAll<HTMLElement>('.fy-item .kt-page-tab__name')];
            const selected = document.querySelector<HTMLElement>('.fy-item .kt-page-tab[aria-selected="true"]');
            const box = list?.getBoundingClientRect();
            const at = selected?.getBoundingClientRect();
            return {
              overflows: (list?.scrollWidth ?? 0) > (list?.clientWidth ?? 0) + 1,
              left: Math.round(list?.scrollLeft ?? 0),
              start: arrow('start'),
              end: arrow('end'),
              dots: names.some(each => getComputedStyle(each).textOverflow === 'ellipsis'),
              inSight:
                box !== undefined && at !== undefined && at.left >= box.left - 1 && at.right <= box.right + 1,
            };
          });
        // Opening an item moves no box around the row: the sheet still stands at its top.
        expect(await page.evaluate(() => document.querySelector('.fy-ask-sheet')?.scrollTop ?? -1), 'the sheet was not scrolled to the row').toBe(0);
        const first = await read();
        expect(first.overflows, 'sixteen pages do not fit the row').toBe(true);
        expect(first.end && !first.start, 'an arrow only at the end that has more').toBe(true);
        expect(first.dots, 'no name cut with dots').toBe(false);
        await run.shot(page, `tabs-${String(cell.width)}-${cell.mode}`);
        // The wheel over the row moves the row.
        await page.locator('.fy-item .kt-page-tabs__list').hover();
        await page.mouse.wheel(0, 300);
        await page.waitForTimeout(300);
        const wheeled = await read();
        expect(wheeled.left, 'the wheel moved the row').toBeGreaterThan(first.left);
        expect(wheeled.start, 'more now waits at the start too').toBe(true);
        // An arrow at the end moves it on; the last page, chosen, stands in sight.
        await page.locator('.fy-item [data-page-tabs-arrow="end"]').click();
        await page.waitForTimeout(500);
        expect((await read()).left).toBeGreaterThan(wheeled.left);
        await page.locator('.fy-item .kt-page-tabs__list').getByRole('tab', { name: 'Part 16', exact: true }).click();
        await page.waitForTimeout(500);
        const last = await read();
        expect(last.inSight, 'the chosen tab is in sight').toBe(true);
        expect(last.end, 'nothing more waits beyond the last').toBe(false);
        // The first again by key: in sight at the other end.
        await page.keyboard.press('Home');
        await page.waitForTimeout(500);
        const home = await read();
        expect(home.inSight && home.left <= 1, 'Home brings the first page into sight').toBe(true);
      });
    });
});
