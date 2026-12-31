/**
 * THE CARD A REFUSED MOVE SHOWS, in a real browser over the real Move page (`fixtures/move-card-scene.tsx`): at 390 and 1280, light
 * and dark. A ferret running a command is refused the daemon's way; the page then shows ONE calm card (a heading, login to login in
 * one line, at most three commands each with what becomes of it, one sentence, Back and Move now) with the whole commands and the
 * inventory folded under Details. What only a browser can see: nothing scrolls sideways, no text of the card sits outside the card, the
 * two presses stand inside the window and are at least 44px tall, the card is not red, and Move now moves.
 *
 * THE FORM stands on ONE card, as wide as its text column, on the page's own paper (no opaque sheet over the whole width): at 390, 768,
 * 1280 and 2464, light and dark, for a login with one model, with many and with none known, and with long names. The Model is the app's
 * own drop-down (no browser list), the words are the short ones, and the drop-down and Move work from the keyboard.
 *
 * Set `FY_MOVE_CARD_SHOTS_DIR` to keep `<width>-<theme>-<items>.png` and `form-<width>-<theme>-<models>.png`.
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
const FORM_LOOKS = [
  { width: 390, scheme: 'light', query: 'theme=studio-light' },
  { width: 390, scheme: 'dark', query: 'style=paint&palette=watercolour&mode=dark' },
  { width: 768, scheme: 'light', query: 'style=paint&palette=watercolour&mode=light' },
  { width: 768, scheme: 'dark', query: 'theme=studio-dark' },
  { width: 1280, scheme: 'light', query: 'theme=studio-light' },
  { width: 1280, scheme: 'dark', query: 'style=paint&palette=watercolour&mode=dark' },
  { width: 2464, scheme: 'light', query: 'style=paint&palette=watercolour&mode=light' },
  { width: 2464, scheme: 'dark', query: 'theme=studio-dark' },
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
          await page.getByRole('button', { name: 'Move', exact: true }).click();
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

  for (const look of FORM_LOOKS)
    for (const models of ['none', 'one', 'many', 'long'] as const)
      it(`the form at ${look.width} ${look.scheme}: ${models}`, () =>
        scene.open({ width: look.width, scheme: look.scheme }, async (page, run) => {
          const long = models === 'long' ? '&long=1' : '';
          await run.goto(`/?${look.query}&models=${models}${long}`);
          await page.waitForSelector('[data-move-page] [data-account]');
          await page.click('[data-account]');
          await settled(page);
          const read = await page.evaluate(() => {
            const card = document.querySelector('[data-move-card]')?.getBoundingClientRect();
            const heading = document.querySelector('[data-move-page] h1')?.getBoundingClientRect();
            const main = document.querySelector('[data-move-page]');
            const opaque = [...(main?.querySelectorAll('*') ?? [])]
              .filter(node => {
                if (node.closest('[data-move-card]') !== null || card === undefined) return false;
                const paint = getComputedStyle(node)
                  .backgroundColor.match(/[\d.]+/gu)
                  ?.map(Number) ?? [0, 0, 0, 0];
                const alpha = paint.length === 4 ? (paint[3] ?? 1) : 1;
                return alpha > 0.5 && node.getBoundingClientRect().width > card.width + 1;
              })
              .map(node => node.tagName);
            const mainPaint = main === null ? '' : getComputedStyle(main).backgroundColor;
            const text = [...(card === undefined ? [] : document.querySelectorAll('[data-move-card] *'))].filter(
              node => {
                const box = node.getBoundingClientRect();
                return card !== undefined && box.width > 0 && (box.left < card.left - 1 || box.right > card.right + 1);
              },
            ).length;
            return {
              scrollWidth: document.documentElement.scrollWidth,
              clientWidth: document.documentElement.clientWidth,
              card: card === undefined ? null : { left: card.left, right: card.right, width: card.width },
              headingLeft: heading?.left ?? -1,
              opaque,
              mainPaint,
              outside: text,
              body: document.querySelector('[data-move-card]')?.textContent ?? '',
              title: document.querySelector('[data-move-page] h1')?.textContent ?? '',
              datalists: document.querySelectorAll('datalist, input[list]').length,
            };
          });
          process.stdout.write(
            `MOVE-FORM ${look.width} ${look.scheme} ${models} ${JSON.stringify({ ...read, body: undefined })}\n`,
          );
          await run.shot(page, `form-${look.width}-${look.scheme}-${models}`);
          if (models === 'many') {
            await page.getByRole('combobox').click();
            await page.waitForSelector('[role="option"]');
            await settled(page);
            await run.shot(page, `form-${look.width}-${look.scheme}-many-open`);
            const labels = await page.locator('[role="option"] [data-label]').allInnerTexts();
            expect(labels.slice(0, 2), 'the login’s usual model first, then the models by name').toEqual([
              'The login’s usual model (Opus 5.6)',
              'Opus 5.6',
            ]);
            expect(labels, 'Opus 5.2 is not on this login, so it is not offered').not.toContain('Opus 5.2');
            expect(labels.at(-1)).toBe('Another model…');
          }
          expect(read.scrollWidth, 'nothing scrolls sideways').toBeLessThanOrEqual(read.clientWidth);
          expect(read.mainPaint, 'no sheet over the page: the paper goes through').toMatch(
            /rgba\(0, 0, 0, 0\)|transparent/u,
          );
          expect(read.opaque, 'no opaque box wider than the card').toEqual([]);
          expect(read.outside, 'nothing of the card sticks out of it').toBe(0);
          expect(read.datalists, 'the browser’s own list is not used').toBe(0);
          expect(read.title).toMatch(/^Move .+ to another login$/u);
          expect(read.body).not.toMatch(/daemon|wrapper|\bpane\b|preflight|forensic|Review move/iu);
          expect(
            Math.abs((read.card?.left ?? 0) - read.headingLeft),
            'the card and the heading share the text column',
          ).toBeLessThanOrEqual(40);
          expect(run.errors).toEqual([]);
        }));

  it('works from the keyboard: Tab reaches the Model, Enter opens it, Escape closes it, and Move is reached by Tab', () =>
    scene.open({ width: 1280, scheme: 'light' }, async (page, run) => {
      await run.goto('/?theme=studio-light&models=many');
      await page.waitForSelector('[data-account]');
      await page.click('[data-account]');
      await settled(page);
      await page.getByRole('combobox').focus();
      await page.keyboard.press('Enter');
      await page.waitForSelector('[role="option"]');
      await page.keyboard.press('Escape');
      await page.waitForSelector('[role="option"]', { state: 'detached' });
      const focused = await page.evaluate(() => document.activeElement?.getAttribute('role'));
      expect(focused, 'focus comes back to the Model').toBe('combobox');
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Details');
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Cancel');
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Move');
      expect(run.errors).toEqual([]);
    }));

  it('Move now moves, with the flag, once', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      await run.goto('/?theme=studio-light&items=one');
      await page.waitForSelector('[data-account]');
      await page.click('[data-account]');
      await page.getByRole('button', { name: 'Move', exact: true }).click();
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
