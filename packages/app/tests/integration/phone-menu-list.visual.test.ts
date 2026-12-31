/**
 * THE PHONE'S MENU IS NEVER EMPTY under Find (an unfolded Fold, about 720 to 760 px wide, drew Find, the close button and the dock with
 * nothing between them), in a real browser over the REAL app (`fixtures/mobile-scene.tsx`, `?layout=<name>` leaves the record an old
 * session would have saved). For every style there is, light and dark, at 360, 720, 757, 767, 768 and 900 px, on the Ferrets page (and
 * on a ferret's chat, Settings and the Inbox at the two ends of the phone range): with the menu open at least one ferret row has a
 * height and stands inside the drawer's box, or, where a layout says "Never", the one sentence that says why does.
 *
 * Only a real Chrome has the heights: a row of the list can be in the page and have none (a slot that is cut, a box with no room).
 * At 768 and wider the drawer is the wide one: a column the layout holds on the RIGHT keeps its edge there by design, so those widths
 * are read for the layouts that put the list in the drawer. Set `FY_MENU_LIST_SHOTS_DIR` to keep `<width>-<layout>-<page>.png`.
 */
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);

const scene = visualScene({ entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname, shots: 'MENU_LIST' });

/** Every style there is: one folder each. */
const STYLE_IDS = readdirSync(join(import.meta.dir, '../../src/theme/packs/style'), { withFileTypes: true })
  .filter(entry => entry.isDirectory())
  .map(entry => entry.name)
  .sort();

/** What the list slot holds under each saved layout, and whether the wide drawer draws it too. */
const LAYOUTS = [
  { name: 'fresh', query: '', draws: 'rows', wide: true },
  { name: 'right-board', query: '&layout=right-board', draws: 'rows', wide: false },
  { name: 'held-nothing', query: '&layout=held-nothing', draws: 'rows', wide: false },
  { name: 'phone-right', query: '&layout=phone-right', draws: 'rows', wide: true },
  { name: 'never', query: '&layout=never', draws: 'note', wide: false },
] as const;
const WIDTHS = [360, 720, 757, 767, 768, 900] as const;
const PAGES = { ferrets: '/d/ws/ferrets', chat: '/d/ws/ferrets/zoe/chat', settings: '/d/ws/settings', inbox: '/d/ws/agenda' } as const;

interface Cell {
  readonly layout: (typeof LAYOUTS)[number];
  readonly width: (typeof WIDTHS)[number];
  readonly page: keyof typeof PAGES;
}
const cells: Cell[] = [];
for (const layout of LAYOUTS)
  for (const width of WIDTHS) {
    if (width >= 768 && !layout.wide) continue;
    cells.push({ layout, width, page: 'ferrets' });
    if (width === 360 || width === 757)
      for (const page of ['chat', 'settings', 'inbox'] as const) if (layout.name !== 'held-nothing') cells.push({ layout, width, page });
  }

describe('the phone menu under Find', () => {
  it('draws a ferret row with a height (or its one sentence) in every style, light and dark, whatever the saved layout', async () => {
    const problems: string[] = [];
    let judged = 0;
    const one = async (cell: Cell): Promise<void> => {
      const at = `${cell.width}px ${cell.layout.name} ${cell.page}`;
      const t0 = Date.now();
      await scene.open({ width: cell.width, mode: 'light' }, async (page, run) => {
        await run.goto(`${PAGES[cell.page]}?theme=studio-light${cell.layout.query}`);
        await page.waitForSelector('#root *', { timeout: 15_000 });
        if (cell.width < 768) {
          await page.waitForSelector('button[aria-label="Menu"], [data-chat-menu]', { timeout: 15_000 }).catch(async (error: unknown) => {
            const seen = await page.evaluate(() => ({ url: location.pathname, text: document.body.innerText.slice(0, 160), buttons: [...document.querySelectorAll('button')].map(b => b.getAttribute('aria-label') ?? b.textContent?.slice(0, 20)).slice(0, 12) }));
            throw new Error(`no menu button: ${JSON.stringify(seen)} ${String(error)}`);
          });
          await page.locator('button[aria-label="Menu"], [data-chat-menu]').first().click();
        }
        console.log('TRIAL', at, 'menu open', Date.now() - t0);
        await page.waitForSelector('.fy-drawer');
        if (cell.layout.draws === 'rows') await page.waitForSelector('.fy-drawer [data-sbar-session]', { timeout: 15_000 });
        else await page.waitForSelector('.fy-drawer [data-slot="drawer-list-note"]', { timeout: 15_000 });
        await settled(page, { within: 30_000 });
        await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important; }' });
        for (const mode of ['light', 'dark'])
          for (const style of STYLE_IDS) {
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
                  return note !== null && (note.textContent ?? '').trim() !== '' && inside(note.getBoundingClientRect())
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
        console.log('TRIAL', at, 'swept', Date.now() - t0);
        await run.shot(page, `${cell.width}-${cell.layout.name}-${cell.page}`);
        if (run.errors.length > 0) problems.push(`${at}: page errors ${run.errors.join(' | ')}`);
      }).catch((error: unknown) => {
        problems.push(`${at}: ${String(error instanceof Error ? error.message : error).split('\n')[0]}`);
      });
    };
    const only = cells.filter(cell => (process.env.FY_TRIAL_PAGE ?? cell.page).includes(cell.page)).slice(0, Number(process.env.FY_TRIAL_CELLS ?? cells.length));
    for (let from = 0; from < only.length; from += 6) await Promise.all(only.slice(from, from + 6).map(one));
    expect(STYLE_IDS.length, 'the style folders were read').toBeGreaterThanOrEqual(17);
    if (process.env.FY_TRIAL_CELLS === undefined) expect(judged).toBe(cells.length * 2 * STYLE_IDS.length);
    expect(problems).toEqual([]);
  });
});
