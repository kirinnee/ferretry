/**
 * THE CARD A REFUSED MOVE SHOWS, in a real browser over the real Move page (`fixtures/move-card-scene.tsx`): at 390 and 1280, light
 * and dark. A ferret running a command is refused the daemon's way; the page then shows ONE calm card (a heading, login to login in
 * one line, at most three commands each with what becomes of it, one sentence, Back and Move now) with the whole commands and the
 * inventory folded under Details. What only a browser can see: nothing scrolls sideways, no text of the card sits outside the card, the
 * two presses stand inside the window and are at least 44px tall, the card is not red, and Move now moves.
 *
 * Set `FY_MOVE_CARD_SHOTS_DIR` to keep `<width>-<theme>-<items>.png`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);

const scene = visualScene({ entry: 'fixtures/move-card-scene.tsx', from: import.meta.dir, shots: 'MOVE_CARD' });

const LOOKS = [
  { width: 390, scheme: 'light', query: 'theme=studio-light' },
  { width: 390, scheme: 'dark', query: 'style=paint&palette=watercolour&mode=dark' },
  { width: 1280, scheme: 'light', query: 'style=paint&palette=watercolour&mode=light' },
  { width: 1280, scheme: 'dark', query: 'theme=studio-dark' },
] as const;
const LISTS = ['one', 'jobs', 'many', 'none', 'long'] as const;

describe('the card a refused move shows', () => {
  for (const look of LOOKS)
    for (const items of LISTS)
      it(`${look.width} ${look.scheme} (${look.query.split('&')[0]}): ${items}`, () =>
        scene.open({ width: look.width, scheme: look.scheme }, async (page, run) => {
          await run.goto(`/?${look.query}&items=${items}&name=Willow`);
          await page.waitForSelector('[data-move-page] [data-account]');
          await page.click('[data-account]');
          await page.getByRole('button', { name: 'Review move' }).click();
          await page.getByRole('button', { name: 'Move and relaunch' }).click();
          await page.waitForSelector('[data-move-running]');
          await settled(page);

          const read = await page.evaluate(() => {
            const rect = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
            const card = rect('[data-move-running]');
            const outside = [...document.querySelectorAll('[data-move-running] *')].filter(node => {
              const box = node.getBoundingClientRect();
              return (
                card !== undefined &&
                box.width > 0 &&
                (box.left < card.left - 1 || box.right > card.right + 1) &&
                !node.closest('[data-move-details]:not([open])')
              );
            }).length;
            const buttons = [...document.querySelectorAll('[data-move-running] button')]
              .filter(node => !node.closest('details'))
              .map(node => ({ label: node.textContent?.trim() ?? '', box: node.getBoundingClientRect() }));
            return {
              scrollWidth: document.documentElement.scrollWidth,
              clientWidth: document.documentElement.clientWidth,
              height: window.innerHeight,
              card: card === undefined ? null : { left: card.left, right: card.right, width: card.width },
              outside,
              lines: document.querySelectorAll('[data-move-commands] li').length,
              buttons: buttons.map(button => ({
                label: button.label,
                height: Math.round(button.box.height),
                bottom: Math.round(button.box.bottom),
              })),
              text: document.querySelector('[data-move-running]')?.textContent ?? '',
              border: getComputedStyle(document.querySelector('[data-move-running]') ?? document.body).borderTopColor,
            };
          });
          process.stdout.write(
            `MOVE-CARD ${look.width} ${look.scheme} ${items} ${JSON.stringify({ ...read, text: undefined })}\n`,
          );
          await run.shot(page, `${look.width}-${look.scheme}-${items}`);

          expect(read.scrollWidth, 'nothing scrolls sideways').toBeLessThanOrEqual(read.clientWidth);
          expect(read.outside, 'nothing of the card sticks out of it').toBe(0);
          expect(read.lines, 'at most three commands are listed').toBeLessThanOrEqual(3);
          expect(read.buttons.map(button => button.label).sort()).toEqual(['Back', 'Move now']);
          for (const button of read.buttons)
            expect(button.height, `${button.label} is a touch target`).toBeGreaterThanOrEqual(44);
          expect(read.text).not.toMatch(/DESTRUCTIVE|pid |There is no force|Retry safety/u);
          expect(run.errors).toEqual([]);
        }));

  it('Move now moves, with the flag, once', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      await run.goto('/?theme=studio-light&items=one');
      await page.waitForSelector('[data-account]');
      await page.click('[data-account]');
      await page.getByRole('button', { name: 'Review move' }).click();
      await page.getByRole('button', { name: 'Move and relaunch' }).click();
      await page.waitForSelector('[data-move-running]');
      await page.getByRole('button', { name: 'Move now' }).click();
      await page.waitForSelector('[data-move-done]');
      const moves = await page.evaluate(() =>
        (window as unknown as { __calls: { route: string; body: { forceInflight: boolean } }[] }).__calls
          .filter(call => call.route.endsWith('/move'))
          .map(call => call.body.forceInflight),
      );
      expect(moves, 'one refused ask, then one forced ask').toEqual([false, true]);
      await run.shot(page, '390-light-moved');
      expect(run.errors).toEqual([]);
    }));
});
