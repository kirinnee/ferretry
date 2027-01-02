/**
 * THE BAR HANGS BELOW THE HEAD OF WHAT IS OPEN, in a real browser over the REAL app: with the dead-computer bar (its real classes and markup, hung by
 * script in the real strip: the scene cannot make a computer silent; the live component is held by the unit rows) and a held page's "As of" line over the
 * page, the controls of the head (the chat's Menu and tab, an item's X, dots and row of pages) still take the press (what is at their centre is
 * themselves), the bar is ONE line on a phone, and the message box has not moved. What the bar lies on in an item and in the Inbox comes out from under
 * it with a pull, and stands still while the bar comes and goes. Two files share these rows so each stays under 30 s.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from './index.ts';

setDefaultTimeout(120_000);

/** The bar as the shell draws it (`DeadComputerBar`) and a mark as `StaleMark` draws it, hung in the shell's own strip. */
const hang = (): void => {
  const float = document.querySelector('[data-slot="status-float"]');
  const bar = document.createElement('div');
  bar.className = 'fy-dead__bar';
  bar.setAttribute('data-test-bar', '');
  bar.innerHTML =
    '<p class="fy-dead__line"><span class="fy-dead__short"><span class="fy-dead__who">seed-computer-90</span><span class="fy-dead__what"> is offline</span></span>' +
    '<span class="fy-dead__full">seed-computer-90 has not answered since 3:42 PM.</span></p><div class="fy-dead__ways"><div class="fy-dead__row">' +
    '<button type="button" class="kt-btn" data-dead-try="">Try again</button>' +
    '<button type="button" class="kt-btn" data-dead-remove="">Remove this computer</button></div></div>' +
    '<button type="button" class="kt-btn fy-dead__more" data-dead-more="">More</button>' +
    '<button type="button" class="fy-dead__x" data-dead-dismiss="" aria-label="Hide">x</button>';
  float?.append(bar);
  const mark = document.createElement('p');
  mark.setAttribute('data-stale-mark', '');
  mark.textContent = 'As of 3:42 PM PST';
  float?.append(mark);
};

export interface FloatHeadCell {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly path: string;
  readonly controls: readonly string[];
  readonly oneLine: boolean;
  /** The head of a page that scrolls under the lines: what follows it can be pulled out from under them, and never moves by itself. */
  readonly pullsOut?: string;
}

/** Where the first thing drawn after the head stands, where the bar ends, how far its page is scrolled and can be; `to` scrolls it there first. */
const underBar = (given: { readonly head: string; readonly to?: number }) => {
  let first = document.querySelector(given.head)?.nextElementSibling as HTMLElement;
  while (first.getBoundingClientRect().height === 0) first = first.nextElementSibling as HTMLElement;
  let box = first.parentElement as HTMLElement;
  while (!/auto|scroll/u.test(getComputedStyle(box).overflowY)) box = box.parentElement as HTMLElement;
  if (given.to !== undefined) box.scrollTop = given.to;
  return {
    first: Math.round(first.getBoundingClientRect().top),
    bar: Math.round(document.querySelector('[data-test-bar]')?.getBoundingClientRect().bottom ?? -1),
    at: Math.round(box.scrollTop),
    way: box.scrollHeight - box.clientHeight,
  };
};
/** The lowest place a thumb can pull the page at: right over what stands at the foot, which on a short page is empty. */
const thumb = () => ({
  x: Math.round(innerWidth * (innerWidth >= 768 ? 0.6 : 0.5)),
  y: Math.round(
    (document.querySelector('.fy-ask-foot, .fy-ask-reply')?.getBoundingClientRect().top ?? innerHeight * 0.8) - 12,
  ),
});
const unhang = (): void => {
  for (const line of document.querySelectorAll('[data-slot="status-float"] > *')) line.remove();
};

export const floatHeadRows = (cells: readonly FloatHeadCell[]): void => {
  // Started here, not beside the imports: two files share these rows in one process, and a scene stops with the file that started it.
  const scene = visualScene({
    entry: new URL('../../integration/fixtures/mobile-scene.tsx', import.meta.url).pathname,
    shots: 'MENU_LIST',
  });

  describe('the bar and the head', () => {
    for (const cell of cells)
      it(`${cell.name}: Menu, tab, X and dots take their press with the bar there; the message box stays`, async () => {
        await scene.open({ width: cell.width, height: cell.height, mode: 'light' }, async (page, run) => {
          await run.goto(cell.path);
          await page.waitForSelector('[data-slot="status-float"]', { state: 'attached' });
          await settled(page, { within: 30_000 });
          const composer = () =>
            page.evaluate(() =>
              Math.round(document.querySelector('[data-composer-send]')?.getBoundingClientRect().top ?? -1),
            );
          const before = await composer();
          const head = cell.pullsOut;
          const still = head === undefined ? undefined : await page.evaluate(underBar, { head });
          // The item is longer than the screen and the Inbox of this scene is not: each holds one half of the rule for a bar that goes.
          const long = head === '.fy-ask-head';
          if (still !== undefined) expect(still.way > 0, 'the page is longer than the screen').toBe(long);
          await page.evaluate(hang);
          await run.shot(page, `status-float-head-${cell.name}`);
          const bar = await page.evaluate(() => {
            const box = document.querySelector('[data-test-bar]')?.getBoundingClientRect();
            const name = document.querySelector('[data-test-bar] .fy-dead__who');
            const size = (of: string) => Math.round(document.querySelector(of)?.getBoundingClientRect().width ?? -1);
            return {
              height: Math.round(box?.height ?? -1),
              top: Math.round(box?.top ?? -1),
              nameCut: Math.max(0, (name?.scrollWidth ?? 0) - (name?.clientWidth ?? 0)),
              x: size('[data-test-bar] [data-dead-dismiss]'),
              more: size('[data-test-bar] [data-dead-more]'),
            };
          });
          if (cell.oneLine) {
            expect(bar.height, 'one row').toBeLessThanOrEqual(48);
            expect(bar.nameCut, 'the whole name of the computer can be read').toBe(0);
          }
          expect(bar.height).toBeGreaterThan(20);
          expect(bar.x, 'the X is there with a mouse too').toBeGreaterThanOrEqual(28);
          if (cell.width >= 768) {
            expect(bar.more, '"More" is only for a phone').toBe(0);
            expect(bar.height, 'one row where there is room').toBeLessThanOrEqual(60);
          }
          const reached = await page.evaluate(
            (names: readonly string[]) =>
              Object.fromEntries(
                names.map(name => {
                  const element = document.querySelector(name);
                  if (element === null) return [name, null];
                  const box = element.getBoundingClientRect();
                  const at = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
                  return [name, at !== null && element.contains(at)];
                }),
              ),
            cell.controls,
          );
          for (const name of cell.controls) expect(reached[name], `${name} takes the press`).toBe(true);
          expect(await composer(), 'the message box has not moved').toBe(before);
          if (head === undefined || still === undefined) return;
          const frame = async () =>
            await page.evaluate(() => new Promise(done => requestAnimationFrame(() => setTimeout(done, 0))));
          await frame();
          const under = await page.evaluate(underBar, { head });
          expect(under.first, 'nothing moved when the bar came').toBe(still.first);
          expect(under.bar, 'the bar lies on the first thing of the page').toBeGreaterThan(under.first);
          const at = await page.evaluate(thumb);
          await page.mouse.move(at.x, at.y);
          await page.mouse.wheel(0, -4_000);
          for (let look = 0; look < 40 && (await page.evaluate(underBar, { head })).at > 0; look += 1)
            await page.waitForTimeout(50);
          const pulled = await page.evaluate(underBar, { head });
          await run.shot(page, `status-float-pulled-${cell.name}`);
          expect(pulled.first, 'a pull brings it out from under the bar').toBeGreaterThanOrEqual(pulled.bar);
          await page.evaluate(unhang);
          await frame();
          expect(
            (await page.evaluate(underBar, { head })).first,
            'pulled out, a long page stays when the bar goes, and a short one keeps no empty strip',
          ).toBe(long ? pulled.first : still.first);
          await page.evaluate(underBar, { head, to: under.at });
          await frame();
          const after = await page.evaluate(underBar, { head });
          expect([after.first, after.at], 'scrolled past, the room is gone and nothing moved').toEqual([
            still.first,
            still.at,
          ]);
          await page.evaluate(hang);
          await frame();
          await page.evaluate(unhang);
          await frame();
          const gone = await page.evaluate(underBar, { head });
          expect([gone.first, gone.at], 'the bar came and went and nothing moved').toEqual([still.first, still.at]);
          if (head === '.fy-ask-head') {
            // The same item with few words: they end far above the foot, and a pull in the empty space brings out what lies under the bar too.
            const way = await page.evaluate(() => {
              for (const part of document.querySelectorAll<HTMLElement>('.fy-item__panel > *'))
                part.style.display = 'none';
              const box = document.querySelector('.fy-ask-sheet');
              return (box?.scrollHeight ?? -1) - (box?.clientHeight ?? 0);
            });
            expect(way, 'the short page does not scroll').toBe(0);
            const bare = await page.evaluate(underBar, { head });
            await page.evaluate(hang);
            await frame();
            const held = (await page.evaluate(underBar, { head })).at;
            expect(held, 'the short page is scrolled by the room').toBeGreaterThan(0);
            // A line of the page's own comes while the bar is there.
            await page.evaluate(() => {
              const line = document.createElement('p');
              line.style.height = '40px';
              document.querySelector('.fy-item__panel')?.append(line);
            });
            await frame();
            expect((await page.evaluate(underBar, { head })).at, 'the page stands still when it grows').toBe(held);
            const low = await page.evaluate(thumb);
            await page.mouse.move(low.x, low.y);
            await page.mouse.wheel(0, -4_000);
            for (let look = 0; look < 40 && (await page.evaluate(underBar, { head })).at > 0; look += 1)
              await page.waitForTimeout(50);
            const short = await page.evaluate(underBar, { head });
            expect(short.first, 'a pull brings it out on a short page too').toBeGreaterThanOrEqual(short.bar);
            // It can not be scrolled past the room, so the room does not wait for that.
            await page.evaluate(unhang);
            await frame();
            const left = await page.evaluate(underBar, { head });
            expect([left.first, left.at], 'no empty strip stays on a short page').toEqual([bare.first, 0]);
            await page.evaluate(hang);
            await frame();
            // Opened while the bar hangs: the head is new to the page, and the page begins under the bar, with no way to scroll.
            await page.evaluate(async of => {
              const own = document.querySelector(of) as HTMLElement;
              const [parent, next] = [own.parentElement, own.nextSibling];
              own.remove();
              await new Promise(done => requestAnimationFrame(() => setTimeout(done, 0)));
              parent?.insertBefore(own, next);
            }, head);
            await frame();
            const begun = await page.evaluate(underBar, { head });
            expect(begun.first, 'opened under the bar it begins below it').toBeGreaterThanOrEqual(begun.bar);
            // A press holds it at every width alike, and waiting for its release costs a third of a second: once, on the phone.
            const press = cell.width < 768;
            if (press) await page.mouse.down();
            await page.evaluate(unhang);
            await frame();
            if (press) {
              expect((await page.evaluate(underBar, { head })).first, 'nothing moves under a press').toBe(begun.first);
              await page.mouse.up();
            }
            for (let look = 0; look < 40 && (await page.evaluate(underBar, { head })).first !== bare.first; look += 1)
              await page.waitForTimeout(50);
            const free = await page.evaluate(underBar, { head });
            expect([free.first, free.at], 'let go, the strip is gone too').toEqual([bare.first, 0]);
            await page.evaluate(hang);
            await frame();
            // Last, for it takes the cards out of the page: with them the tabs are not under the title, without them they are.
            const gap = () =>
              page.evaluate(() => {
                const top = document.querySelector('[data-test-bar]')?.getBoundingClientRect().top ?? -1;
                return Math.round(top - (document.querySelector('.fy-ask-head')?.getBoundingClientRect().bottom ?? 0));
              });
            expect(await gap(), 'right below the title').toBeLessThanOrEqual(8);
            if ((await page.$('.fy-item .kt-page-tabs')) === null) return;
            await page.evaluate(() => document.querySelector('.fy-item-cards')?.classList.remove('fy-item-cards'));
            expect(await gap(), 'with the tabs right under the title, below the tabs').toBeGreaterThan(40);
            return;
          }
          if (head !== '.fy-inbox-head') return;
          await page.evaluate(hang);
          await frame();
          // An item opened from the Inbox stands in the same box: the way that box was given for the Inbox goes with the Inbox's head.
          await page.locator('.fy-inbox-row').first().click();
          await page.waitForSelector('.fy-ask-head');
          const lost = () =>
            page.evaluate(() => {
              const high = () => document.querySelector('.fy-ask-page')?.getBoundingClientRect().height ?? -1;
              const now = high();
              const given = [...document.querySelectorAll<HTMLElement>('.fy-main, .fy-overlay__body')].map(box => {
                const was = box.style.paddingBlockEnd;
                box.style.paddingBlockEnd = '';
                return () => (box.style.paddingBlockEnd = was);
              });
              const whole = high();
              for (const back of given) back();
              return { high: now > 300, lost: Math.round(whole - now) };
            });
          await frame();
          expect(await lost(), 'the item has its whole height under the bar').toEqual({ high: true, lost: 0 });
          await page.evaluate(unhang);
          await frame();
          expect(await lost(), 'and when the bar has gone').toEqual({ high: true, lost: 0 });
        });
      });
  });
};
