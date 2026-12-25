/**
 * A FERRET ASKED FOR A SETTING, in a real browser: the card draws with its buttons 44 px tall, nothing scrolls sideways, the press
 * says what it did in a polite `role="status"` and Undo puts it back — at 390 (with the keyboard open) and 1280, light and dark.
 * The scene (`fixtures/setting-card-scene.tsx`) is the real `SettingCard` over made-up settings held in memory.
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
  { name: '390-dark-keyboard', width: 390, height: 420, scheme: 'dark' },
  { name: '1280-light', width: 1280, height: 800, scheme: 'light' },
  { name: '1280-dark', width: 1280, height: 800, scheme: 'dark' },
];

const buttons = async (page: Page): Promise<{ readonly name: string; readonly height: number; readonly width: number }[]> =>
  await page.evaluate(() =>
    [...document.querySelectorAll('[data-setting-card] button')].map(each => {
      const box = each.getBoundingClientRect();
      return { name: each.textContent ?? '', height: box.height, width: box.width };
    }),
  );

const noSidewaysScroll = async (page: Page): Promise<number> =>
  await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const cell of CELLS) {
  it(`the menu card offers, keeps and undoes (${cell.name})`, () =>
    scene.open(cell, async (page, run) => {
      await run.goto(`/?theme=studio-${cell.scheme}&card=menu`);
      await page.waitForSelector('[data-setting-card="offer"]');
      const offered = await buttons(page);
      expect(offered.map(each => each.name)).toEqual(['Use A bar at the bottom here', 'On all my devices']);
      expect(await page.locator('[data-setting-card]').innerText()).not.toContain('Kept on your computer');
      // The filled button stands on screen, above the composer, even with the keyboard open.
      const use = (await page.getByRole('button', { name: 'Use A bar at the bottom here' }).boundingBox()) as { y: number; height: number };
      const composer = (await page.getByText('Message the ferret…').boundingBox()) as { y: number };
      expect(use.y + use.height).toBeLessThanOrEqual(composer.y);
      for (const each of offered) expect(each.height).toBeGreaterThanOrEqual(44);
      expect(await noSidewaysScroll(page)).toBeLessThanOrEqual(0);
      await run.shot(page, `menu-offer-${cell.name}`);
      const heightBefore = ((await page.locator('[data-setting-card]').boundingBox()) as { height: number }).height;
      await page.getByRole('button', { name: 'Use A bar at the bottom here' }).click();
      await page.waitForSelector('[data-setting-card="kept"]');
      const heightAfter = ((await page.locator('[data-setting-card]').boundingBox()) as { height: number }).height;
      console.log(`CARDHEIGHT ${cell.name} before=${String(heightBefore)} after=${String(heightAfter)}`);
      expect(await page.locator('[role="status"]').innerText()).toContain('Where the menu is');
      for (const each of await buttons(page)) expect(each.height).toBeGreaterThanOrEqual(44);
      await run.shot(page, `menu-kept-${cell.name}`);
      // Half a second passes before a second press counts.
      await page.waitForTimeout(1100);
      await page.getByRole('button', { name: 'Undo' }).click();
      await page.waitForSelector('[data-setting-card="offer"]');
      expect(run.errors).toEqual([]);
    }));

  it(`quiet hours say what they silence, and edit as two times (${cell.name})`, () =>
    scene.open(cell, async (page, run) => {
      await run.goto(`/?theme=studio-${cell.scheme}&card=quiet`);
      await page.waitForSelector('[data-setting-card="offer"]');
      expect(await page.locator('[data-setting-card]').innerText()).toContain('“needs you” ones too');
      expect(await page.locator('input[type="time"]').count()).toBe(2);
      // One clock: the line and the button say the window as the fields do (no stored 24-hour "to" text unless the device writes so).
      const fieldText = await page.locator('input[type="time"]').first().inputValue();
      expect(fieldText).toBe('22:00');
      // The two fields start at one left edge and are one width.
      const [first, second] = (await Promise.all((await page.locator('input[type="time"]').all()).map(async each => await each.boundingBox()))) as { x: number; width: number }[];
      expect(Math.abs((first as { x: number }).x - (second as { x: number }).x)).toBeLessThanOrEqual(1);
      expect(Math.abs((first as { width: number }).width - (second as { width: number }).width)).toBeLessThanOrEqual(1);
      // The words keep room: the target's text is not squeezed to a letter beside the fields, and the fields stay inside the card.
      expect((await page.locator('.fy-setting-words').boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(120);
      const edge = (await page.locator('[data-setting-card]').boundingBox()) as { x: number; width: number };
      for (const box of await page.locator('input[type="time"]').all()) {
        const at = (await box.boundingBox()) as { x: number; width: number };
        expect(at.x + at.width).toBeLessThanOrEqual(edge.x + edge.width);
      }
      for (const each of await buttons(page)) expect(each.height).toBeGreaterThanOrEqual(44);
      for (const box of await page.locator('input[type="time"]').all())
        expect((await box.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      expect(await noSidewaysScroll(page)).toBeLessThanOrEqual(0);
      await run.shot(page, `quiet-offer-${cell.name}`);
      await page.getByRole('button', { name: /^Use / }).click();
      await page.waitForSelector('[data-setting-card="kept"]');
      await run.shot(page, `quiet-kept-${cell.name}`);
      expect(run.errors).toEqual([]);
    }));

  for (const [which, label] of [['quiet', /^Use /], ['menu', /^Use /], ['menu', /^On all my devices$/]] as const) {
    it(`a double tap on the button never lands on a link (${which} ${String(label)}, ${cell.name})`, () =>
      scene.open(cell, async (page, run) => {
        await run.goto(`/?theme=studio-${cell.scheme}&card=${which}`);
        await page.waitForSelector('[data-setting-card="offer"]');
        const here = new URL(page.url()).pathname;
        for (const gap of [120, 700]) {
          await run.goto(`/?theme=studio-${cell.scheme}&card=${which}`);
          await page.waitForSelector('[data-setting-card="offer"]');
          const button = page.getByRole('button', { name: label });
          await button.scrollIntoViewIfNeeded();
          const box = (await button.boundingBox()) as { x: number; y: number; width: number; height: number };
          const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
          await page.mouse.click(at.x, at.y);
          await page.waitForSelector('[data-setting-card="kept"]');
          // Undo stands at the left end of the row: it does not overlap where the pressed button was, in x or y.
          const undoBox = (await page.getByRole('button', { name: 'Undo' }).boundingBox()) as { x: number; y: number; width: number; height: number };
          const apart = undoBox.x + undoBox.width <= box.x || box.x + box.width <= undoBox.x || undoBox.y + undoBox.height <= box.y || box.y + box.height <= undoBox.y;
          expect(apart).toBe(true);
          // What stands under the finger after the press: a button or nothing, never a link.
          const under = await page.evaluate(point => document.elementFromPoint(point.x, point.y)?.closest('a') !== null, at);
          expect(under).toBe(false);
          await page.waitForTimeout(gap);
          await page.mouse.click(at.x, at.y);
          await page.waitForTimeout(200);
          expect(new URL(page.url()).pathname).toBe(here);
          expect(await page.locator('[data-setting-card]').count()).toBe(1);
          // A slow second tap on the spot of the pressed button must not take the change back: Undo stands somewhere else.
          expect(await page.locator('[data-setting-card]').first().getAttribute('data-setting-card')).toBe('kept');
        }
        expect(run.errors).toEqual([]);
      }));
  }

  for (const which of ['folded', 'superseded'] as const) {
    it(`the folded card is one line: its words left, "Open again" right (${which}, ${cell.name})`, () =>
      scene.open(cell, async (page, run) => {
        await run.goto(`/?theme=studio-${cell.scheme}&card=${which}`);
        await page.waitForSelector('[data-setting-card="folded"]');
        const folded = page.locator('[data-setting-card="folded"]').first();
        const words = (await folded.locator('.fy-setting-quiet').boundingBox()) as { x: number; y: number; width: number; height: number };
        const open = (await folded.getByRole('button', { name: 'Open again' }).boundingBox()) as { x: number; y: number; width: number; height: number };
        console.log(`FOLDED ${which} ${cell.name} words=${JSON.stringify(words)} button=${JSON.stringify(open)}`);
        // One row: the button's middle is inside the words' height span, or the words wrap across it, and it stands to the right of the words' start.
        expect(open.y).toBeLessThan(words.y + words.height);
        expect(open.x).toBeGreaterThan(words.x);
        await run.shot(page, `folded-${which}-${cell.name}`);
        expect(await noSidewaysScroll(page)).toBeLessThanOrEqual(0);
        expect(run.errors).toEqual([]);
      }));
  }

  it(`turning off "needs you" warns before the press (${cell.name})`, () =>
    scene.open(cell, async (page, run) => {
      await run.goto(`/?theme=studio-${cell.scheme}&card=notice`);
      await page.waitForSelector('[data-setting-card="offer"]');
      expect(await page.locator('[data-setting-card]').innerText()).toContain('no longer hear');
      expect(await noSidewaysScroll(page)).toBeLessThanOrEqual(0);
      await run.shot(page, `notice-offer-${cell.name}`);
      expect(run.errors).toEqual([]);
    }));
}

const box = async (page: Page, name: string | RegExp) => {
  await page.getByRole('button', { name }).scrollIntoViewIfNeeded();
  return (await page.getByRole('button', { name }).boundingBox()) as { x: number; y: number; width: number; height: number };
};

for (const cell of CELLS) {
  for (const which of ['menu', 'density', 'quiet'] as const) {
    for (const taps of [[120], [300], [700], [100, 100], [120, 120, 120]] as const) {
      it(`taps ${taps.join('+')} ms apart on USE and on UNDO: one change, one undo, never Settings (${which}, ${cell.name})`, () =>
        scene.open(cell, async (page, run) => {
          await run.goto(`/?theme=studio-${cell.scheme}&card=${which}`);
          await page.waitForSelector('[data-setting-card="offer"]');
          const here = new URL(page.url()).pathname;
          const use = await box(page, /^Use /);
          const at = { x: use.x + use.width / 2, y: use.y + use.height / 2 };
          await page.mouse.click(at.x, at.y);
          for (const gap of taps) {
            await page.waitForTimeout(gap);
            await page.mouse.click(at.x, at.y);
          }
          await page.waitForTimeout(200);
          expect(new URL(page.url()).pathname).toBe(here);
          expect(await page.locator('[data-setting-card]').first().getAttribute('data-setting-card')).toBe('kept');
          // Undo, past the swallow time, then the same taps at ITS spot.
          await page.waitForTimeout(1100);
          const undo = await box(page, 'Undo');
          const back = { x: undo.x + undo.width / 2, y: undo.y + undo.height / 2 };
          await page.mouse.click(back.x, back.y);
          for (const gap of taps) {
            await page.waitForTimeout(gap);
            await page.mouse.click(back.x, back.y);
          }
          await page.waitForTimeout(200);
          expect(new URL(page.url()).pathname).toBe(here);
          expect(await page.locator('[data-setting-card]').count()).toBe(1);
          expect(await page.locator('[data-setting-card]').first().getAttribute('data-setting-card')).toBe('offer');
          expect(run.errors).toEqual([]);
        }));
    }
  }

  it(`the link to Settings never stands within reach of a spot a button had, and the buttons rest for a second after a press (${cell.name})`, () =>
    scene.open(cell, async (page, run) => {
      for (const which of ['menu', 'density'] as const) {
        await run.goto(`/?theme=studio-${cell.scheme}&card=${which}`);
        await page.waitForSelector('[data-setting-card="offer"]');
        const here = new URL(page.url()).pathname;
        // Chrome moves a tap up to 6 px to the nearest control: so a button's spot must be further than that from the link, in every state.
        const REACH = 8;
        const centres = async (): Promise<{ x: number; y: number }[]> =>
          await page.evaluate(() =>
            [...document.querySelectorAll('[data-setting-card] button')].map(each => {
              const box = each.getBoundingClientRect();
              return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
            }),
          );
        const apart = async (spots: readonly { x: number; y: number }[]): Promise<number> =>
          await page.evaluate(points => {
            const box = (document.querySelector('a.fy-setting-link') as HTMLElement).getBoundingClientRect();
            return Math.min(
              ...points.map(point => {
                const dx = Math.max(box.left - point.x, 0, point.x - box.right);
                const dy = Math.max(box.top - point.y, 0, point.y - box.bottom);
                return Math.hypot(dx, dy);
              }),
            );
          }, spots as { x: number; y: number }[]);
        const before = await centres();
        await page.getByRole('button', { name: /^Use / }).click();
        await page.waitForSelector('[data-setting-card="kept"]');
        expect(await apart(before)).toBeGreaterThan(REACH);
        // The quiet second: the buttons say they rest, and a click anywhere on the card does nothing.
        expect(await page.getByRole('button', { name: 'Undo' }).getAttribute('aria-disabled')).toBe('true');
        const kept = await centres();
        await page.mouse.click((kept[0] as { x: number }).x, (kept[0] as { y: number }).y);
        expect(await page.locator('[data-setting-card]').first().getAttribute('data-setting-card')).toBe('kept');
        await page.waitForTimeout(1200);
        expect(await page.getByRole('button', { name: 'Undo' }).getAttribute('aria-disabled')).toBeNull();
        await page.getByRole('button', { name: 'Undo' }).click();
        await page.waitForSelector('[data-setting-card="offer"]');
        expect(await apart(kept)).toBeGreaterThan(REACH);
        expect(new URL(page.url()).pathname).toBe(here);
      }
      expect(run.errors).toEqual([]);
    }));
}
