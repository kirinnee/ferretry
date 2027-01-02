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
            // An arrow lies over the row's end: in sight is what stands under none.
            const edge = (end: string) =>
              document.querySelector(`.fy-item [data-page-tabs-arrow="${end}"]`)?.getBoundingClientRect();
            const [from, to] = [edge('start')?.right ?? box?.left ?? 0, edge('end')?.left ?? box?.right ?? 0];
            return {
              overflows: (list?.scrollWidth ?? 0) > (list?.clientWidth ?? 0) + 1,
              left: Math.round(list?.scrollLeft ?? 0),
              wide: list?.clientWidth,
              start: arrow('start'),
              end: arrow('end'),
              dots: names.some(each => getComputedStyle(each).textOverflow === 'ellipsis'),
              on: selected?.textContent,
              inSight: at !== undefined && at.left >= from - 1 && at.right <= to + 1,
            };
          });
        /** What the row says once it is right and at rest: two looks in a row, the same place. A slow machine gets its time, a quick one waits for nothing. */
        const once = async (right: (now: Awaited<ReturnType<typeof read>>) => boolean) => {
          let now = await read();
          for (let same = 0, looks = 0; same < 1 && looks < 40; looks += 1) {
            await page.waitForTimeout(50);
            const next = await read();
            same = right(next) && next.left === now.left ? same + 1 : 0;
            now = next;
          }
          return now;
        };
        // Opening an item moves no box around the row: the sheet still stands at its top.
        expect(
          await page.evaluate(() => document.querySelector('.fy-ask-sheet')?.scrollTop ?? -1),
          'the sheet was not scrolled to the row',
        ).toBe(0);
        const first = await read();
        expect(first.overflows, 'sixteen pages do not fit the row').toBe(true);
        expect(first.end && !first.start, 'an arrow only at the end that has more').toBe(true);
        expect(first.dots, 'no name cut with dots').toBe(false);
        await run.shot(page, `tabs-${String(cell.width)}-${cell.mode}`);
        // The wheel over the row moves the row.
        await page.locator('.fy-item .kt-page-tabs__list').hover();
        await page.mouse.wheel(0, 300);
        const wheeled = await once(now => now.left > first.left && now.start);
        expect(wheeled.left, 'the wheel moved the row').toBeGreaterThan(first.left);
        expect(wheeled.start, 'more now waits at the start too').toBe(true);
        // An arrow at the end moves it on; the last page, chosen, stands in sight.
        // Where the wheel already brought the row to its end (a wide window), no arrow stands there any more: that is the rule, not a miss.
        if (wheeled.end) {
          await page.locator('.fy-item [data-page-tabs-arrow="end"]').click();
          expect((await once(now => now.left > wheeled.left)).left).toBeGreaterThan(wheeled.left);
        } else
          expect(
            await page.locator('.fy-item [data-page-tabs-arrow="end"]').count(),
            'no arrow at an end with nothing beyond',
          ).toBe(0);
        await page.locator('.fy-item .kt-page-tabs__list').getByRole('tab', { name: 'Part 16', exact: true }).click();
        const last = await once(now => now.inSight && !now.end);
        expect(last.on, 'the pressed tab is the chosen one').toBe('Part 16');
        expect(
          [wheeled.wide, last.wide],
          'an arrow more in the middle and the button on a page to read took no room from the row',
        ).toEqual([first.wide, first.wide]);
        expect(last.inSight, 'the chosen tab is in sight').toBe(true);
        expect(last.end, 'nothing more waits beyond the last').toBe(false);
        // The row is hidden in full screen: it comes back with the same tab whole in sight; by Escape in the wide window, by the button on a phone.
        // The item stands at its top, and nothing is read on inside: the whole page stands as it did after it. (Its short page gets the length of a long one,
        // else there is nothing to scroll.) The line of who read on: `full-screen-line.visual.test.ts`; every way out: the agenda's `item-round.test.tsx`.
        const stands = () =>
          page.evaluate(() => ({
            down: Math.round(document.querySelector('.fy-ask-sheet')?.scrollTop ?? -1),
            row: Math.round(document.querySelector('.fy-item .kt-page-tabs__list')?.getBoundingClientRect().top ?? -1),
          }));
        await page.evaluate(() => {
          const text = document.querySelector<HTMLElement>('.fy-item__panel');
          if (text !== null) text.style.minHeight = '4000px';
        });
        const before = await stands();
        expect(before.down, 'the item at its top').toBe(0);
        await page.locator('[data-item-full="off"]').click();
        await page.waitForSelector('[data-reading-full]');
        await page.waitForTimeout(100);
        await (cell.width === 390 ? page.locator('[data-item-full="on"]').click() : page.keyboard.press('Escape'));
        await page.waitForSelector('[data-reading-full]', { state: 'detached' });
        expect(await once(now => now.inSight && !now.end), 'after full screen').toMatchObject({
          inSight: true,
          end: false,
        });
        expect(await stands(), 'nothing read on: the page stands as it did').toEqual(before);
        await page.locator('.fy-item .kt-page-tab[aria-selected="true"]').focus();
        // The first again by key: in sight at the other end.
        await page.keyboard.press('Home');
        const home = await once(now => now.inSight && now.left <= 1);
        expect(home.inSight && home.left <= 1, 'Home brings the first page into sight').toBe(true);
      });
    });
});
