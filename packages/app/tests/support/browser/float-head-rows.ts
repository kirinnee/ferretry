/**
 * THE BAR HANGS BELOW THE HEAD OF WHAT IS OPEN, in a real browser over the REAL app: with the dead-computer bar (its real classes and markup, hung by
 * script in the real strip: the scene cannot make a computer silent; the live component is held by the unit rows) and a held page's "As of" line over the
 * page, the controls of the head (the chat's Menu and tab, an item's X, dots and row of pages) still take the press (what is at their centre is
 * themselves), the bar is ONE line on a phone, and the message box has not moved. Two files share these rows so each stays under 30 s.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from './index.ts';

setDefaultTimeout(120_000);

/** The bar as the shell draws it (`DeadComputerBar`) and a mark as `StaleMark` draws it, hung in the shell's own strip. */
const hang = (): void => {
  const float = document.querySelector('[data-slot="status-float"]');
  const bar = document.createElement('div');
  bar.className = 'fy-dead__bar';
  bar.setAttribute('data-test-bar', '');
  bar.innerHTML =
    '<p class="fy-dead__line">Laptop has not answered since 3:42 PM.</p><div class="fy-dead__ways"><div class="fy-dead__row">' +
    '<button type="button" class="kt-btn" data-dead-try="">Try again</button>' +
    '<button type="button" class="kt-btn" data-dead-remove="">Remove this computer</button></div></div>' +
    '<button type="button" class="kt-btn fy-dead__more" data-dead-more="">More</button>' +
    '<button type="button" class="fy-dead__x" data-dead-dismiss="" aria-label="Hide">x</button>';
  float?.append(bar);
  const mark = document.createElement('p');
  mark.setAttribute('data-stale-mark', '');
  mark.textContent = 'As of 3:42 PM PST';
  float?.append(mark);
};

export interface FloatHeadCell {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly path: string;
  readonly controls: readonly string[];
  readonly oneLine: boolean;
}

export const floatHeadRows = (cells: readonly FloatHeadCell[]): void => {
  // Started here, not beside the imports: two files share these rows in one process, and a scene stops with the file that started it.
  const scene = visualScene({
    entry: new URL('../../integration/fixtures/mobile-scene.tsx', import.meta.url).pathname,
    shots: 'MENU_LIST',
  });

  describe('the bar and the head', () => {
    for (const cell of cells)
      it(`${cell.name}: Menu, tab, X and dots take their press with the bar there; the message box stays`, async () => {
        await scene.open({ width: cell.width, height: cell.height, mode: 'light' }, async (page, run) => {
          await run.goto(cell.path);
          await page.waitForSelector('[data-slot="status-float"]', { state: 'attached' });
          await settled(page, { within: 30_000 });
          const composer = () =>
            page.evaluate(() =>
              Math.round(document.querySelector('[data-composer-send]')?.getBoundingClientRect().top ?? -1),
            );
          const before = await composer();
          await page.evaluate(hang);
          await run.shot(page, `status-float-head-${cell.name}`);
          const bar = await page.evaluate(() => {
            const box = document.querySelector('[data-test-bar]')?.getBoundingClientRect();
            return { height: Math.round(box?.height ?? -1), top: Math.round(box?.top ?? -1) };
          });
          if (cell.oneLine) expect(bar.height, 'one line').toBeLessThanOrEqual(48);
          expect(bar.height).toBeGreaterThan(20);
          const parts = await page.evaluate(() => {
            const x = document.querySelector('[data-test-bar] [data-dead-dismiss]')?.getBoundingClientRect();
            const more = document.querySelector('[data-test-bar] [data-dead-more]')?.getBoundingClientRect();
            return { x: Math.min(x?.width ?? 0, x?.height ?? 0), more: (more?.height ?? 0) > 0 };
          });
          expect(parts.x, 'the X has a size of its own, with a mouse too').toBeGreaterThanOrEqual(28);
          expect(parts.more, '"More" is only for the one line of a phone').toBe(cell.oneLine);
          const reached = await page.evaluate(
            (names: readonly string[]) =>
              Object.fromEntries(
                names.map(name => {
                  const element = document.querySelector(name);
                  if (element === null) return [name, null];
                  const box = element.getBoundingClientRect();
                  const at = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
                  return [name, at !== null && element.contains(at)];
                }),
              ),
            cell.controls,
          );
          for (const name of cell.controls) expect(reached[name], `${name} takes the press`).toBe(true);
          expect(await composer(), 'the message box has not moved').toBe(before);
        });
      });
  });
};
