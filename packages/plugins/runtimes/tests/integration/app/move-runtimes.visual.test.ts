/**
 * THE MOVE PAGE OVER THE REAL LIST OF LOGINS, in a real browser (`fixtures/move-runtimes-scene.tsx`): the real Move page with the real
 * Runtimes panel in its login field, closed and open, at 390 and 1280, light and dark. What only a browser can see: nothing scrolls
 * sideways, the list opens inside the window, the card stays one card. What the page says: it opens on ANOTHER login (the ready one
 * with the most room), under the box ONE line of what is left (a number and when it refills) and no health check, the list has the
 * login with the most room on top and the ferret's own last, marked "now", each row with one second line.
 *
 * Set `FY_MOVE_RUNTIMES_SHOTS_DIR` to keep `<width>-<theme>-closed.png`, `-open.png` and `<width>-light-none-ready.png`.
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
          left: document.querySelector('[data-runtime-left]')?.textContent ?? '',
          chosen:
            document.querySelector('[data-runtime-select] [role="combobox"], [data-runtime-select] button')
              ?.textContent ?? '',
          move: [...document.querySelectorAll<HTMLButtonElement>('[data-move-card] button')].find(button =>
            (button.textContent ?? '').trim().startsWith('Move'),
          )?.disabled,
        }));
        expect(closed.scroll, 'nothing scrolls sideways').toBeLessThanOrEqual(closed.client);
        expect(closed.cards, 'one card').toBe(1);
        expect(closed.typedBoxes, 'the real list holds the slot: no typed login box beside it').toBe(0);
        expect(closed.text).not.toMatch(
          /refresh_due|daemon|wrapper|Check now|inference quota|sign-in on this machine/iu,
        );
        expect(closed.chosen, 'it opens on ANOTHER login: the ready one with the most room').toContain('Night shift');
        expect(closed.left, 'one line of what is left, and when it refills').toMatch(/^\d+% left · refills in 2 h/u);
        expect(closed.text).not.toContain('Choose another login');
        expect(closed.move, 'Move can be pressed at once').toBe(false);

        await page.locator('[data-move-page] [data-runtime-select] button').first().click();
        await settled(page);
        await run.shot(page, `${look.width}-${look.scheme}-open`);
        const open = await page.evaluate(() => {
          const list = document.querySelector('[role="listbox"], [role="dialog"], [role="menu"]');
          const box = list?.getBoundingClientRect();
          const rows = [...(list?.querySelectorAll('[role="option"]') ?? [])].map(row => ({
            label: row.querySelector('[data-label]')?.textContent ?? '',
            text: row.textContent ?? '',
          }));
          return {
            scroll: document.documentElement.scrollWidth,
            client: document.documentElement.clientWidth,
            right: box?.right ?? -1,
            left: box?.left ?? -1,
            opened: box !== undefined,
            wide: window.innerWidth,
            rows,
          };
        });
        expect(open.opened, 'the list opened').toBe(true);
        expect(open.scroll).toBeLessThanOrEqual(open.client);
        expect(open.left).toBeGreaterThanOrEqual(0);
        expect(open.right).toBeLessThanOrEqual(open.wide);
        expect(open.rows.map(row => row.label.replace(/ \(Claude Code\)$/u, ''))).toEqual([
          expect.stringContaining('Night shift'),
          'Studio quick fixes',
          'Claude 3',
          'Claude',
        ]);
        expect(open.rows.at(-1)?.text, 'the ferret’s own login is last and says now').toContain('now');
        expect(open.rows.find(row => row.label.startsWith('Claude 3'))?.text).toContain('needs sign-in');
        expect(open.rows.filter(row => /needs sign-in/u.test(row.text))).toHaveLength(1);
        expect(open.rows.map(row => row.text).join(' ')).not.toMatch(/sign-in on this machine|\b5h\b/u);
        expect(run.errors).toEqual([]);
      }));

  for (const width of [390, 1280] as const)
    it(`says so in one line when no other login is ready, at ${width}`, () =>
      scene.open({ width, scheme: 'light' }, async (page, run) => {
        await run.goto('/?theme=studio-light&ready=none');
        await page.waitForSelector('[data-move-page] [data-runtime-select]');
        await settled(page);
        await run.shot(page, `${width}-light-none-ready`);
        const read = await page.evaluate(() => ({
          line: document.querySelector('[data-runtime-none-ready]')?.textContent ?? '',
          scroll: document.documentElement.scrollWidth,
          client: document.documentElement.clientWidth,
          move: [...document.querySelectorAll<HTMLButtonElement>('[data-move-card] button')].find(button =>
            (button.textContent ?? '').trim().startsWith('Move'),
          )?.disabled,
        }));
        expect(read.line).toBe('No other login is ready to take it.');
        expect(read.move, 'nothing to move to: Move waits').toBe(true);
        expect(read.scroll).toBeLessThanOrEqual(read.client);
        expect(run.errors).toEqual([]);
      }));
});
