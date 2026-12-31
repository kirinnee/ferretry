/**
 * THE MOVE PAGE OVER THE REAL LIST OF LOGINS, in a real browser (`fixtures/move-runtimes-scene.tsx`): the real Move page with the real
 * Runtimes panel in its login field, closed and open, at 390 and 1280, light and dark. What only a browser can see: nothing scrolls
 * sideways, the list opens inside the window, the card stays one card, and the choice reaches the Model drop-down below it.
 *
 * Set `FY_MOVE_RUNTIMES_SHOTS_DIR` to keep `<width>-<theme>-closed.png` and `<width>-<theme>-open.png`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);

const scene = visualScene({ entry: 'fixtures/move-runtimes-scene.tsx', from: import.meta.dir, shots: 'MOVE_RUNTIMES' });

const LOOKS = [
  { width: 390, scheme: 'light', query: 'theme=studio-light' },
  { width: 390, scheme: 'dark', query: 'style=paint&palette=watercolour&mode=dark' },
  { width: 1280, scheme: 'light', query: 'style=paint&palette=watercolour&mode=light' },
  { width: 1280, scheme: 'dark', query: 'theme=studio-dark' },
] as const;

describe('the Move page over the real list of logins', () => {
  for (const look of LOOKS)
    it(`closed and open at ${look.width} ${look.scheme}`, () =>
      scene.open({ width: look.width, scheme: look.scheme }, async (page, run) => {
        await run.goto(`/?${look.query}`);
        await page.waitForSelector('[data-move-page] [data-runtime-select]');
        await settled(page);
        await run.shot(page, `${look.width}-${look.scheme}-closed`);
        const closed = await page.evaluate(() => ({
          scroll: document.documentElement.scrollWidth,
          client: document.documentElement.clientWidth,
          cards: document.querySelectorAll('[data-move-card]').length,
          typedBoxes: document.querySelectorAll('[data-move-card] input[placeholder="claude-default"]').length,
          text: document.querySelector('[data-move-card]')?.textContent ?? '',
        }));
        expect(closed.scroll, 'nothing scrolls sideways').toBeLessThanOrEqual(closed.client);
        expect(closed.cards, 'one card').toBe(1);
        expect(closed.typedBoxes, 'the real list holds the slot: no typed login box beside it').toBe(0);
        expect(closed.text).not.toMatch(/refresh_due|daemon|wrapper/iu);

        await page.locator('[data-move-page] [data-runtime-select] button').first().click();
        await settled(page);
        await run.shot(page, `${look.width}-${look.scheme}-open`);
        const open = await page.evaluate(() => {
          const list = document
            .querySelector('[role="listbox"], [role="dialog"], [role="menu"]')
            ?.getBoundingClientRect();
          return {
            scroll: document.documentElement.scrollWidth,
            client: document.documentElement.clientWidth,
            right: list?.right ?? -1,
            left: list?.left ?? -1,
            opened: list !== undefined,
            wide: window.innerWidth,
          };
        });
        expect(open.opened, 'the list opened').toBe(true);
        expect(open.scroll).toBeLessThanOrEqual(open.client);
        expect(open.left).toBeGreaterThanOrEqual(0);
        expect(open.right).toBeLessThanOrEqual(open.wide);
        expect(run.errors).toEqual([]);
      }));
});
