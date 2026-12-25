/**
 * A FERRET ASKED FOR A SETTING, in a real browser, for the one thing only a real Chrome can show: where a TAP lands. Chrome moves a tap
 * of up to 6 px to the nearest control, so a second tap of a double tap (120 ms to 700 ms later) on the spot of the button that was just
 * pressed lands on whatever stands near that spot after the card has drawn itself again: once it was the link that leaves the chat
 * for Settings (8 of 8 on a phone). The card takes no click for a second after a press that did something, and its link stands in
 * a place no button ever takes. The scene (`fixtures/setting-card-scene.tsx`) is the real `SettingCard` over made-up settings.
 * `FY_SETTING_CARD_SHOTS_DIR` keeps a picture of every state.
 */
import { expect, it } from 'bun:test';
import type { Page } from 'playwright-core';
import { type CellLike, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/setting-card-scene.tsx', from: import.meta.dir, shots: 'SETTING_CARD' });

interface Cell extends CellLike {
  readonly name: string;
}
const CELLS: readonly Cell[] = [
  { name: '390-light', width: 390, height: 844, scheme: 'light' },
  { name: '1280-light', width: 1280, height: 800, scheme: 'light' },
];

interface Spot {
  readonly x: number;
  readonly y: number;
}

/** The middle of a button, scrolled into view first (a phone's keyboard leaves little room). */
const spotOf = async (page: Page, name: string | RegExp): Promise<Spot> => {
  const button = page.getByRole('button', { name });
  await button.scrollIntoViewIfNeeded();
  const box = (await button.boundingBox()) as { x: number; y: number; width: number; height: number };
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

/** Taps at one spot, `gaps` apart (the first tap at once). */
const tap = async (page: Page, at: Spot, gaps: readonly number[]): Promise<void> => {
  await page.mouse.click(at.x, at.y);
  for (const gap of gaps) {
    await page.waitForTimeout(gap);
    await page.mouse.click(at.x, at.y);
  }
  await page.waitForTimeout(150);
};

const stateOf = async (page: Page): Promise<string | null> =>
  await page.locator('[data-setting-card]').first().getAttribute('data-setting-card');

for (const cell of CELLS) {
  it(`a second tap on the spot of Use, and on the spot of Undo, does nothing and never leaves the chat (${cell.name})`, () =>
    scene.open(cell, async (page, run) => {
      for (const gaps of [[120], [700]] as const) {
        await run.goto(`/?theme=studio-${cell.scheme}&card=menu`);
        await page.waitForSelector('[data-setting-card="offer"]');
        const here = new URL(page.url()).pathname;
        await tap(page, await spotOf(page, /^Use /), gaps);
        expect(new URL(page.url()).pathname).toBe(here);
        expect(await stateOf(page)).toBe('kept');
        // Past the quiet second, a person pressing Undo, and tapping the same spot again.
        await page.waitForTimeout(1100);
        await tap(page, await spotOf(page, 'Undo'), gaps);
        expect(new URL(page.url()).pathname).toBe(here);
        expect(await stateOf(page)).toBe('offer');
        expect(await page.locator('[data-setting-card]').count()).toBe(1);
      }
      expect(run.errors).toEqual([]);
    }));

  it(`the link to Settings never stands within reach of a spot a button had, and the buttons rest for a second after a press (${cell.name})`, () =>
    scene.open(cell, async (page, run) => {
      await run.goto(`/?theme=studio-${cell.scheme}&card=density`);
      await page.waitForSelector('[data-setting-card="offer"]');
      // Chrome moves a tap up to 6 px to the nearest control: a button's spot must be further than that from the link, in every state.
      const REACH = 8;
      const spots = async (): Promise<Spot[]> =>
        await page.evaluate(() =>
          [...document.querySelectorAll('[data-setting-card] button')].map(each => {
            const box = each.getBoundingClientRect();
            return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
          }),
        );
      const apart = async (points: readonly Spot[]): Promise<number> =>
        await page.evaluate(list => {
          const box = (document.querySelector('a.fy-setting-link') as HTMLElement).getBoundingClientRect();
          return Math.min(
            ...list.map(point =>
              Math.hypot(Math.max(box.left - point.x, 0, point.x - box.right), Math.max(box.top - point.y, 0, point.y - box.bottom)),
            ),
          );
        }, points as Spot[]);
      const offered = await spots();
      await page.getByRole('button', { name: /^Use / }).click();
      await page.waitForSelector('[data-setting-card="kept"]');
      expect(await apart(offered)).toBeGreaterThan(REACH);
      // The quiet second: the buttons say they rest, and a click on the card does nothing.
      expect(await page.getByRole('button', { name: 'Undo' }).getAttribute('aria-disabled')).toBe('true');
      const kept = await spots();
      await page.mouse.click((kept[0] as Spot).x, (kept[0] as Spot).y);
      expect(await stateOf(page)).toBe('kept');
      await page.waitForTimeout(1100);
      expect(await page.getByRole('button', { name: 'Undo' }).getAttribute('aria-disabled')).toBeNull();
      await page.getByRole('button', { name: 'Undo' }).click();
      await page.waitForSelector('[data-setting-card="offer"]');
      expect(await apart(kept)).toBeGreaterThan(REACH);
      expect(run.errors).toEqual([]);
    }));
}
