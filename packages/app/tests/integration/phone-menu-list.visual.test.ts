/**
 * THE PHONE'S MENU IS NEVER EMPTY under Find (an unfolded Fold, 720 to 760 px wide, drew Find, the close button and the dock with
 * nothing between them), in a real browser over the REAL app (`fixtures/mobile-scene.tsx`; `?layout=<name>` leaves the record an old
 * session would have saved). With the menu open at least one ferret row has a height and stands inside the drawer's box, or, where a
 * layout says "Never", the one sentence that says why does. The cells: the layout that held another screen on the right at 360, 720,
 * 757 and 767 px on the Ferrets page and at 360 and 757 on a ferret's chat, Settings and the Inbox; a fresh device at 360, 757, 768 and
 * 900; and every other way of leaving the column out. Four cells read EVERY style there is, light and dark; the rest read once.
 *
 * Only a real Chrome has the heights: a row can be in the page and have none (a slot that is cut, a box with no room). At 768 and wider
 * the drawer is the wide one: a column the layout holds on the RIGHT keeps its edge there by design, so those widths are read for the
 * layouts that put the list in the drawer. Set `FY_MENU_LIST_SHOTS_DIR` to keep `<width>-<layout>-<page>.png`.
 */
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);

const scene = visualScene({
  entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'MENU_LIST',
});

/** Every style there is: one folder each. */
const STYLE_IDS = readdirSync(join(import.meta.dir, '../../src/theme/packs/style'), { withFileTypes: true })
  .filter(entry => entry.isDirectory())
  .map(entry => entry.name)
  .sort();

/** What the list slot holds under each saved layout (`?layout=<name>` of the scene). */
const LAYOUTS = [
  { name: 'fresh', query: '', draws: 'rows' },
  { name: 'right-board', query: '&layout=right-board', draws: 'rows' },
  { name: 'held-nothing', query: '&layout=held-nothing', draws: 'rows' },
  { name: 'phone-right', query: '&layout=phone-right', draws: 'rows' },
  { name: 'never', query: '&layout=never', draws: 'note' },
] as const;
const WIDTHS = [360, 720, 757, 767, 768, 900] as const;
const PAGES = {
  ferrets: '/d/ws/ferrets',
  chat: '/d/ws/ferrets/zoe/chat',
  settings: '/d/ws/settings',
  inbox: '/d/ws/agenda',
} as const;

interface Cell {
  readonly layout: (typeof LAYOUTS)[number];
  readonly width: (typeof WIDTHS)[number];
  readonly page: keyof typeof PAGES;
  /** Every style, light and dark, on this page; the others are read once, in Studio, light (a page load costs more than a read). */
  readonly sweep: boolean;
}
const named = (name: string) => LAYOUTS.find(layout => layout.name === name) as (typeof LAYOUTS)[number];
const cells: Cell[] = [];
const add = (layout: string, width: Cell['width'], page: Cell['page'], sweep = false): void =>
  void cells.push({ layout: named(layout), width, page, sweep });
// The layout that left the Fold's menu empty: every width, the Ferrets page; the other pages at both ends of the phone range.
for (const width of WIDTHS.filter(each => each < 768)) add('right-board', width, 'ferrets', width === 757);
for (const page of ['chat', 'settings', 'inbox'] as const)
  for (const width of [360, 757] as const) add('right-board', width, page);
// A fresh device, and every other way to leave the column out, at the widths that matter.
for (const width of [360, 757, 768, 900] as const) add('fresh', width, 'ferrets', width === 768);
add('held-nothing', 360, 'ferrets', true);
add('phone-right', 757, 'ferrets');
add('phone-right', 900, 'ferrets');
add('never', 767, 'ferrets', true);
add('never', 360, 'settings');

describe('the phone menu under Find', () => {
  it('draws a ferret row with a height (or its one sentence) in every style, light and dark, whatever the saved layout', async () => {
    const problems: string[] = [];
    let judged = 0;
    const one = async (cell: Cell): Promise<void> => {
      const at = `${cell.width}px ${cell.layout.name} ${cell.page}`;
      await scene
        .open({ width: cell.width, mode: 'light' }, async (page, run) => {
          await run.goto(`${PAGES[cell.page]}?theme=studio-light${cell.layout.query}`);
          await page.waitForSelector('#root *', { timeout: 15_000 });
          if (cell.width < 768) {
            await settled(page, { within: 30_000 });
            // The page's own Menu button, as a person presses it; a page that draws none is opened by the shortcut every page keeps.
            const menu = page.locator('button[aria-label="Menu"], [data-chat-menu]').first();
            if ((await menu.count()) > 0) await menu.click();
            else {
              await page.keyboard.press('Control+b');
            }
          }
          await page.waitForSelector('.fy-drawer');
          if (cell.layout.draws === 'rows')
            await page.waitForSelector('.fy-drawer [data-sbar-session]', { timeout: 15_000 });
          else await page.waitForSelector('.fy-drawer [data-slot="drawer-list-note"]', { timeout: 15_000 });
          await settled(page, { within: 30_000 });
          await page.addStyleTag({
            content: '*, *::before, *::after { transition: none !important; animation: none !important; }',
          });
          for (const mode of cell.sweep ? ['light', 'dark'] : ['light'])
            for (const style of cell.sweep ? STYLE_IDS : ['studio']) {
              const miss = await page.evaluate(
                async ({ kind, style, mode }) => {
                  document.documentElement.dataset.style = style;
                  document.documentElement.dataset.mode = mode;
                  await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
                  const drawer = document.querySelector('.fy-drawer')?.getBoundingClientRect();
                  if (drawer === undefined) return 'no drawer on the screen';
                  const inside = (box: DOMRect): boolean =>
                    box.height > 0 &&
                    box.width > 0 &&
                    box.top >= drawer.top - 1 &&
                    box.bottom <= drawer.bottom + 1 &&
                    box.top < window.innerHeight;
                  if (kind === 'note') {
                    const note = document.querySelector('.fy-drawer [data-slot="drawer-list-note"]');
                    return note !== null &&
                      (note.textContent ?? '').trim() !== '' &&
                      inside(note.getBoundingClientRect())
                      ? null
                      : 'no sentence with a height in the drawer';
                  }
                  const rows = [...document.querySelectorAll('.fy-drawer [data-sbar-session]')];
                  return rows.some(row => inside(row.getBoundingClientRect()))
                    ? null
                    : `${rows.length} ferret rows in the drawer, none with a height inside it`;
                },
                { kind: cell.layout.draws, style, mode },
              );
              judged += 1;
              if (miss !== null) problems.push(`${at} ${style} ${mode}: ${miss}`);
            }
          await run.shot(page, `${cell.width}-${cell.layout.name}-${cell.page}`);
          if (run.errors.length > 0) problems.push(`${at}: page errors ${run.errors.join(' | ')}`);
        })
        .catch((error: unknown) => {
          problems.push(`${at}: ${String(error instanceof Error ? error.message : error).split('\n')[0]}`);
        });
    };
    for (let from = 0; from < cells.length; from += 7) await Promise.all(cells.slice(from, from + 7).map(one));
    expect(STYLE_IDS.length, 'the style folders were read').toBeGreaterThanOrEqual(17);
    expect(judged).toBe(cells.reduce((sum, cell) => sum + (cell.sweep ? 2 * STYLE_IDS.length : 1), 0));
    expect(problems).toEqual([]);
  });
});
