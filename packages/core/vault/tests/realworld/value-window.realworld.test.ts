/**
 * EVERY CARD THAT TAKES A VALUE, IN THE REQUESTS WINDOW: the box and its Send are in sight together, by what Chrome says stands there, when the card opens
 * and with a phone's keyboard up; Enter is a press on Send and no way round it. The window, the row of answers and the cards are the app's own; the machine
 * behind them is a recorder. FY_VALUE_WINDOW_SHOTS_DIR keeps pictures.
 */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';
import type { Page } from 'playwright-core';

const scene = visualScene({ entry: 'fixtures/value-window-scene.tsx', from: import.meta.dir, shots: 'VALUE_WINDOW' });

/** Whether a part is whole on the screen and nothing lies over its middle: what Chrome finds at its corners is the part itself. */
const inSight = (page: Page, selector: string): Promise<string> =>
  page.evaluate(wanted => {
    const part = [...document.querySelectorAll<HTMLElement>(wanted)].at(0);
    if (part === undefined) return 'not there';
    const at = part.getBoundingClientRect();
    // The middle of each side and of the whole: a corner is round in some styles.
    const [x, y] = [at.left + at.width / 2, at.top + at.height / 2];
    const points = [
      [x, at.top + 3],
      [x, at.bottom - 3],
      [at.left + 4, y],
      [at.right - 4, y],
      [x, y],
    ] as const;
    const hidden = points.filter(([x, y]) => {
      const met = document.elementFromPoint(x, y);
      return met === null || !(part === met || part.contains(met));
    });
    return hidden.length === 0
      ? 'in sight'
      : `${String(hidden.length)} of 5 points hidden, ${String(Math.round(at.top))} to ${String(Math.round(at.bottom))}`;
  }, selector);
const sent = (page: Page): Promise<number> =>
  page.evaluate(
    () =>
      (window as unknown as { __calls: { route: string }[] }).__calls.filter(call => call.route.endsWith('/deliver'))
        .length,
  );
const LOOK = 'theme=paint-light&style=paint';
const opened = async (page: Page, run: { goto: (path: string) => Promise<void> }, query: string): Promise<void> => {
  await run.goto(`/?${LOOK}&${query}`);
  await page.waitForSelector('[data-requests-live] input', { timeout: 15_000 });
  if (/word|password|four/u.test(query)) await page.waitForSelector('[data-input-shot]');
  await settled(page);
  // The end of the card counts as seen after its half second.
  await page.waitForTimeout(700);
};
const SEND = '[data-requests-answers] [data-input-send]';
const BOX = '[data-requests-modal] input:not([type="checkbox"])';

const SCREENS = [
  { width: 390, height: 844, scheme: 'light' },
  { width: 1280, height: 900, scheme: 'light' },
] as const;

describe('a card that takes a value, in the window', () => {
  for (const screen of SCREENS)
    for (const kind of ['word', 'password', 'four', 'code', 'sudo', 'login', 'many'])
      it(`${kind}: box and Send are in sight when it opens (${String(screen.width)})`, () =>
        scene.open(screen, async (page, run) => {
          await opened(page, run, `window=${kind}&strange=${kind === 'password' ? '1' : '0'}`);
          await run.shot(page, `${kind}-${String(screen.width)}`);
          expect({ box: await inSight(page, BOX), send: await inSight(page, SEND) }).toEqual({
            box: 'in sight',
            send: 'in sight',
          });
          expect(await page.locator(SEND).isDisabled(), 'greyed until something is typed').toBe(true);
          if (kind === 'word')
            expect(await page.getByText('Not secret: the ferret can see this value.').count(), 'said once').toBe(1);
          if (kind === 'password')
            expect(await inSight(page, '[data-input-warning]'), 'the warning is not what gives way').toBe('in sight');
        }));

  for (const kind of ['word', 'four', 'code', 'login'])
    it(`${kind}: with the keyboard up the box and Send stay, and Enter sends once`, () =>
      scene.open({ width: 390, height: 844, scheme: 'light' }, async (page, run) => {
        await opened(page, run, `window=${kind}`);
        const boxes = page.locator(BOX);
        const last = (await boxes.count()) - 1;
        for (let at = 0; at <= last; at += 1) {
          await boxes.nth(at).tap();
          if (at === 0) await page.setViewportSize({ width: 390, height: 500 });
          await page.keyboard.type(kind === 'code' ? '123456' : 'roses');
        }
        // Its moment in sight, and then the half second of the button.
        await page.waitForTimeout(1_200);
        await run.shot(page, `${kind}-390-keyboard`);
        const typing = await page.evaluate(() => {
          document.activeElement?.setAttribute('data-typing', '');
          return document.activeElement?.tagName;
        });
        expect(typing).toBe('INPUT');
        expect({ box: await inSight(page, '[data-typing]'), send: await inSight(page, SEND) }).toEqual({
          box: 'in sight',
          send: 'in sight',
        });
        await page.keyboard.press('Enter');
        await page.waitForFunction(() =>
          (window as unknown as { __calls: { route: string }[] }).__calls.some(call => call.route.endsWith('/deliver')),
        );
        expect(await sent(page)).toBe(1);
        expect(run.errors).toEqual([]);
      }));

  it('a new warning asks for a moment: what is typed stays, and Enter then is not a way round it', () =>
    scene.open({ width: 390, height: 844, scheme: 'light' }, async (page, run) => {
      await opened(page, run, 'window=word');
      await page.locator(BOX).tap();
      await page.keyboard.type('roses');
      await page.evaluate(() => (window as unknown as { __warn: () => void }).__warn());
      await page.waitForSelector('[data-input-warning]');
      await page.keyboard.press('Enter');
      expect(await sent(page)).toBe(0);
      expect(await page.locator(BOX).inputValue()).toBe('roses');
      await page.waitForTimeout(1_200);
      await run.shot(page, 'warned-390');
      for (const part of ['[data-input-warning]', BOX, SEND]) expect(await inSight(page, part), part).toBe('in sight');
      expect(await page.locator(BOX).inputValue()).toBe('roses');
      await page.locator(SEND).tap();
      await page.waitForFunction(() =>
        (window as unknown as { __calls: { route: string }[] }).__calls.some(call => call.route.endsWith('/deliver')),
      );
      expect(await sent(page)).toBe(1);
    }));

  it('a word that is pasted and sent with Enter at once goes at the first press', () =>
    scene.open({ width: 1280, height: 900, scheme: 'light' }, async (page, run) => {
      await opened(page, run, 'window=password');
      await page.waitForTimeout(600);
      await page.locator(BOX).click();
      await page.keyboard.insertText('roses');
      await page.keyboard.press('Enter');
      await page.waitForTimeout(400);
      expect(await sent(page)).toBe(1);
    }));

  it('the picture is a low strip at the field, and whole on a press', () =>
    scene.open({ width: 390, height: 844, scheme: 'light' }, async (page, run) => {
      await opened(page, run, 'window=four');
      const height = () => page.locator('[data-input-shot-size]').evaluate(each => each.getBoundingClientRect().height);
      expect(await height()).toBeLessThanOrEqual(112);
      await page.locator('[data-input-shot-size] button').tap();
      await page.waitForSelector('[data-input-shot-size="whole"]');
      expect(await height()).toBeGreaterThan(180);
      await run.shot(page, 'picture-whole-390');
    }));
});
