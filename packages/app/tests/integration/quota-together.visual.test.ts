/**
 * WHAT IS LEFT, ALL LOGINS TOGETHER, on a computer's first page, in a real browser over the real app (the fake machine of
 * `fixtures/mobile-scene.tsx`, `?logins=<state>`; every name and number invented). It checks what a picture cannot promise:
 *
 *  - no sideways scroll at 344, 390, 760 and 1280;
 *  - no text under 12 px inside the block, and the one button at least 44 px high;
 *  - the number is the first thing seen, its refresh the second, the rows after them;
 *  - every state says one true thing: one login, a busy computer, everything full, everything used up, one signed out, nothing
 *    measured, an old reading, a read that has not answered, a read that failed.
 *
 * Set `FY_QUOTA_SHOTS_DIR` to keep `<state>-<width>-<look>-<mode>.png`; `FY_VISUAL_GRID=full` runs every cell.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { cells, settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);

const scene = visualScene({
  entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'QUOTA',
});

type Look = 'paint' | 'flat';
interface Cell {
  readonly width: number;
  readonly scheme: 'light' | 'dark';
  readonly look: Look;
}

const url = (state: string, cell: Cell): string =>
  `/d/ws?logins=${state}&${cell.look === 'paint' ? `style=paint&palette=watercolour&mode=${cell.scheme}` : `theme=studio-${cell.scheme}`}`;

/** Riskiest first: the narrowest phone in the look most people see, then the wide screen in the dark flat look. */
const BUSY_CELLS: readonly Cell[] = [
  { width: 344, scheme: 'light', look: 'paint' },
  { width: 390, scheme: 'light', look: 'paint' },
  { width: 390, scheme: 'dark', look: 'paint' },
  { width: 760, scheme: 'light', look: 'paint' },
  { width: 1280, scheme: 'dark', look: 'flat' },
  { width: 390, scheme: 'light', look: 'flat' },
  { width: 390, scheme: 'dark', look: 'flat' },
  { width: 1280, scheme: 'light', look: 'paint' },
  { width: 1280, scheme: 'dark', look: 'paint' },
  { width: 1280, scheme: 'light', look: 'flat' },
  { width: 760, scheme: 'dark', look: 'flat' },
];
const name = (state: string, cell: Cell): string => `${state}-${cell.width}-${cell.look}-${cell.scheme}`;

/** The card alone, whatever its place on the page: `<name>-card.png` (the whole page is `<name>.png`). */
const cardShot = async (page: Page, shot: string): Promise<void> => {
  const dir = process.env.FY_QUOTA_SHOTS_DIR ?? '';
  if (dir === '') return;
  const card = page.locator('section[aria-label="What is left"]');
  // A card taller than the window is taken in one piece: the window grows to hold it, so no sticky bar lies across it.
  const box = await card.boundingBox();
  const size = page.viewportSize();
  if (box !== null && size !== null)
    await page.setViewportSize({ width: size.width, height: Math.ceil(box.y + box.height + 80) });
  await card.scrollIntoViewIfNeeded();
  await card.screenshot({ path: join(dir, `${shot}-card.png`) });
};

describe('the busy computer: 12 logins of 3 kinds', () => {
  for (const cell of cells(BUSY_CELLS, { sample: ['look'] })) {
    it(`draws the number first, fits, and keeps its text and button sizes (${name('busy', cell)})`, () =>
      scene.open(cell, async (page, run) => {
        await run.goto(url('busy', cell));
        await page.waitForSelector('.fy-together__num', { timeout: 60_000 });
        await settled(page);
        const read = await page.evaluate(() => {
          const top = (selector: string): number =>
            document.querySelector(selector)?.getBoundingClientRect().top ?? Number.NaN;
          const block = document.querySelector('.fy-together');
          const small: string[] = [];
          for (const node of block?.querySelectorAll('*') ?? []) {
            const own = [...node.childNodes].some(
              child => child.nodeType === 3 && (child.textContent ?? '').trim() !== '',
            );
            if (own && Number.parseFloat(getComputedStyle(node).fontSize) < 11.99)
              small.push(node.className.toString());
          }
          const more = [...document.querySelectorAll<HTMLElement>('.fy-together__more')].map(
            b => b.getBoundingClientRect().height,
          );
          return {
            kinds: document.querySelectorAll('.fy-together__kind').length,
            nums: [...document.querySelectorAll('.fy-together__num')].map(n => n.textContent),
            scrollWidth: document.documentElement.scrollWidth,
            clientWidth: document.documentElement.clientWidth,
            numTop: top('.fy-together__num'),
            nextTop: top('.fy-together__row[data-next]'),
            rowTop: top('.fy-hm__logins'),
            small,
            more,
          };
        });
        expect(read.kinds).toBe(3);
        expect(read.nums).toHaveLength(3);
        expect(read.scrollWidth).toBeLessThanOrEqual(read.clientWidth);
        expect(read.numTop).toBeLessThan(read.nextTop);
        expect(read.nextTop).toBeLessThan(read.rowTop);
        expect(read.small).toEqual([]);
        for (const height of read.more) expect(height).toBeGreaterThanOrEqual(44);
        expect(run.errors).toEqual([]);
        await run.shot(page, name('busy', cell));
        await cardShot(page, name('busy', cell));
      }));
  }
});

/** What each state says, as words a person reads. */
const STATES: readonly { readonly state: string; readonly says: string; readonly numbers: number }[] = [
  { state: 'one', says: 'Claude', numbers: 1 },
  { state: 'full', says: '100%', numbers: 3 },
  { state: 'empty', says: '0%', numbers: 3 },
  { state: 'signedout', says: 'signed out', numbers: 1 },
  { state: 'none', says: 'week not measured', numbers: 0 },
  { state: 'old', says: 'not read for 9 days', numbers: 1 },
];
const STATE_CELLS: readonly Cell[] = [
  { width: 390, scheme: 'light', look: 'paint' },
  { width: 1280, scheme: 'dark', look: 'paint' },
];

describe('the other states', () => {
  for (const { state, says, numbers } of STATES)
    for (const cell of cells(STATE_CELLS, { sample: ['look'] }))
      it(`${state}: says "${says}" (${name(state, cell)})`, () =>
        scene.open(cell, async (page, run) => {
          await run.goto(url(state, cell));
          await page.waitForSelector('.fy-together', { timeout: 60_000 });
          await settled(page);
          const read = await page.evaluate(() => ({
            text: document.querySelector('.fy-together')?.textContent ?? '',
            nums: document.querySelectorAll('.fy-together__num').length,
            scrollWidth: document.documentElement.scrollWidth,
            clientWidth: document.documentElement.clientWidth,
          }));
          expect(read.text).toContain(says);
          expect(read.nums).toBe(numbers);
          expect(read.scrollWidth).toBeLessThanOrEqual(read.clientWidth);
          await run.shot(page, name(state, cell));
          await cardShot(page, name(state, cell));
        }));

  for (const [state, says] of [
    ['hold', 'Reading your logins'],
    ['fail', 'Could not read your logins just now'],
  ] as const)
    it(`${state}: the card says "${says}" and draws no number`, () =>
      scene.open(STATE_CELLS[0] as Cell, async (page, run) => {
        await run.goto(url(state, STATE_CELLS[0] as Cell));
        await page.waitForSelector(`text=${says}`, { timeout: 60_000 });
        expect(await page.locator('.fy-together__num').count()).toBe(0);
        await run.shot(page, name(state, STATE_CELLS[0] as Cell));
      }));
});
