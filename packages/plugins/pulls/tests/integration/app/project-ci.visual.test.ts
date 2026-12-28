/**
 * The project page's CI tab in a real browser over made-up runs (owner walk 27 Dec: "menus on one line, titles, 'ago', spacing"):
 * the two menus sit on ONE line side by side, a row says WHEN with "ago" and never loses it to a long branch, a long title wraps
 * to two lines instead of ending in dots, nothing scrolls sideways. 390 and 1280, light and dark. FY_CI_TAB_SHOTS_DIR keeps pictures.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);
const scene = visualScene({ entry: 'fixtures/project-ci-scene.tsx', from: import.meta.dir, shots: 'CI_TAB' });

describe('the CI tab', () => {
  for (const width of [390, 1280] as const)
    for (const mode of ['light', 'dark'] as const)
      it.concurrent(`${width} ${mode}: menus on one line, every row says "ago", a long title wraps, nothing sideways`, () =>
        scene.open({ width, height: width === 390 ? 844 : 800, scheme: mode }, async (page, run) => {
          await run.goto(`/?theme=studio-${mode}`);
          await page.waitForSelector('[data-project-runs]', { timeout: 30_000 });
          await settled(page);
          const read = await page.evaluate(() => {
            const box = (el: Element) => el.getBoundingClientRect();
            const menus = [...document.querySelectorAll('[data-ci-menus] [data-select-box]')].map(box);
            const filters = document.querySelector('[data-ci-filters]');
            const lines = [
              ...document.querySelectorAll('[data-run-row] .flex.text-muted, [data-ci-main] .flex.text-muted'),
            ].map(el => el.textContent ?? '');
            const long = [...document.querySelectorAll('[data-run-row]')].find(el =>
              (el.textContent ?? '').includes('Move the invoice footer'),
            );
            const title = long?.querySelector('.line-clamp-2');
            return {
              menuTops: menus.map(each => Math.round(each.top)),
              menuWidths: menus.map(each => Math.round(each.width)),
              menuRight: menus.length === 0 ? 0 : Math.round(Math.max(...menus.map(each => each.right))),
              filterRight: filters === null ? 0 : Math.round(box(filters).right),
              lines,
              titleLines:
                title === null || title === undefined
                  ? 0
                  : Math.round(box(title).height / Number.parseFloat(getComputedStyle(title).lineHeight)),
              sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            };
          });
          await run.shot(page, `ci-${width}-${mode}`, { fullPage: true });
          expect(read.menuTops.length, 'two menus').toBe(2);
          expect(read.menuTops[0], 'both menus on one line').toBe(read.menuTops[1]);
          expect(read.menuRight, 'the menus stay inside the box').toBeLessThanOrEqual(read.filterRight + 1);
          for (const line of read.lines) expect(line, `"${line}" says when`).toMatch(/ago$/u);
          if (width === 390) expect(read.titleLines, 'the long title wraps to two lines').toBe(2);
          expect(read.sideways).toBeLessThanOrEqual(0);
          expect(run.errors).toEqual([]);
        }));
});
