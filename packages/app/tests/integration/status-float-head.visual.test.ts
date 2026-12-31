/**
 * THE BAR HANGS BELOW THE HEAD OF WHAT IS OPEN, in a real browser over the REAL app at 390: with the dead-computer bar (its real classes and the
 * real strip it hangs in) and a held page's "As of" line over the page, the chat's Menu button and first tab and an open item's X and dots still
 * take the press (what is at their centre is themselves), the bar is ONE line of at most 48 px, and the message box has not moved.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);

const scene = visualScene({
  entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'MENU_LIST',
});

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

describe('the bar and the head', () => {
  for (const cell of [
    {
      name: 'chat',
      path: '/d/ws/ferrets/zoe/chat?asks=1&theme=studio-light',
      controls: ['.fy-chat-menu', '[data-side-tab-row] [role="tab"]'],
    },
    {
      name: 'item',
      path: '/d/ws/agenda/zoe/A1?asks=1&cards=cards-design&theme=studio-light',
      controls: ['.fy-ask-head [data-ask-close]', '.fy-ask-head [data-ask-more]'],
    },
  ] as const)
    it(`${cell.name}: Menu, tab, X and dots take their press with the bar there; the bar is one line; the message box stays`, async () => {
      await scene.open({ width: 390, height: 844, mode: 'light' }, async (page, run) => {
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
        expect(bar.height, 'one line').toBeLessThanOrEqual(48);
        expect(bar.height).toBeGreaterThan(20);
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
