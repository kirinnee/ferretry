/**
 * FULL SCREEN FOR A DESIGN, in a real browser over the REAL app (`fixtures/mobile-scene.tsx`): from the Design tab a button in the item's bar
 * hides the head, the cards and the tabs; what stays is one slim bar, the text, the answers in ONE row and the message box. Approve is
 * still pressable, what was typed in the message box stays, and Back (the bar's button, Escape, the phone's back) returns to the item.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from './index.ts';

setDefaultTimeout(120_000);

export interface FullScreenCell {
  readonly width: number;
  readonly height: number;
  readonly mode: 'light' | 'dark';
  readonly theme: 'studio-light' | 'studio-dark';
}

/** The rows of full screen for a design, over the cells a file is given (two files, so each stays under the 30 s a file may take). */
export const fullScreenRows = (cells: readonly FullScreenCell[]): void => {
  // Started here, not beside the imports: two files share these rows in one process, and a scene stops with the file that started it.
  const scene = visualScene({
    entry: new URL('../../integration/fixtures/mobile-scene.tsx', import.meta.url).pathname,
    shots: 'MENU_LIST',
  });
  describe('full screen for a design', () => {
    for (const cell of cells)
      it(`${String(cell.width)} ${cell.mode}: shows only the bar, the text, the answers and the message box; Back returns to the item with the typed words`, async () => {
        await scene.open({ width: cell.width, height: cell.height, mode: cell.mode }, async (page, run) => {
          await run.goto(`/d/ws/agenda/zoe/A1?asks=1&cards=cards-design&theme=${cell.theme}`);
          await page.waitForSelector('.fy-ask-head');
          await settled(page, { within: 30_000 });
          await page.getByRole('tab', { name: 'Design' }).click();
          const editor = page.getByRole('textbox', { name: /^Answer to / });
          const typed = async (): Promise<string> => (await editor.innerText().catch(() => '')).trim();
          const read = () =>
            page.evaluate(() => {
              const shown = (selector: string) => {
                const element = document.querySelector(selector);
                if (element === null) return false;
                const box = element.getBoundingClientRect();
                return box.width > 0 && box.height > 0 && getComputedStyle(element).display !== 'none';
              };
              const approve = [...document.querySelectorAll('button')].find(each =>
                /^Approve/u.test(each.textContent?.trim() ?? ''),
              );
              const notNow = [...document.querySelectorAll('button')].find(each =>
                /^Not now/u.test(each.textContent?.trim() ?? ''),
              );
              const at = (element: Element | undefined) => Math.round(element?.getBoundingClientRect().top ?? -1);
              return {
                head: shown('.fy-ask-head'),
                cards: shown('[data-item-overview]'),
                tabs: shown('.kt-page-tabs'),
                bar: shown('[data-item-full-bar]'),
                approveOn: approve !== undefined && !(approve as HTMLButtonElement).disabled,
                sameRow: approve !== undefined && notNow !== undefined && at(approve) === at(notNow),
                inView: approve !== undefined && at(approve) > 0 && at(approve) < innerHeight,
                box: [...document.querySelectorAll('[aria-label^="Answer to "]')].some(
                  each => each.getBoundingClientRect().height > 0,
                ),
                barTop: Math.round(document.querySelector('[data-item-full-bar]')?.getBoundingClientRect().top ?? -1),
                backHeight: Math.round(
                  document.querySelector('[data-item-full]')?.getBoundingClientRect().height ?? -1,
                ),
                barHeight: Math.round(
                  document.querySelector('[data-item-full-bar]')?.getBoundingClientRect().height ?? -1,
                ),
                list: shown('.fy-drawer:not(.fy-drawer--overlay)'),
                text: (() => {
                  const box = document.querySelector('.fy-item__panel')?.getBoundingClientRect();
                  const foot = document.querySelector('.fy-ask-reply')?.getBoundingClientRect();
                  const main = document.querySelector('[data-slot="main"]')?.getBoundingClientRect();
                  return {
                    width: Math.round(box?.width ?? -1),
                    gapLeft: Math.round((box?.left ?? 0) - (main?.left ?? 0)),
                    gapRight: Math.round((main?.right ?? 0) - (box?.right ?? 0)),
                    footWidth: Math.round(foot?.width ?? -1),
                  };
                })(),
                chain: (() => {
                  const out: string[] = [];
                  for (
                    let each: Element | null = document.querySelector('[data-item-full-bar]');
                    each !== null && out.length < 8;
                    each = each.parentElement
                  )
                    out.push(
                      `${each.className.toString().slice(0, 30)}@${String(Math.round(each.getBoundingClientRect().top))}`,
                    );
                  return out.join(' < ');
                })(),
              };
            });
          const item = await read();
          expect(item.head && item.tabs, 'the item has its head and tabs').toBe(true);
          await editor.click();
          await editor.pressSequentially('my words');
          expect(await typed(), 'the words were typed').toContain('my words');
          await page.locator('[data-item-full="off"]').click();
          await settled(page, { within: 10_000 });
          expect(await typed(), 'and are there in full screen').toContain('my words');
          const fullScreen = await read();
          expect(fullScreen.head, 'no item head').toBe(false);
          expect(fullScreen.cards, 'no cards').toBe(false);
          expect(fullScreen.tabs, 'no tab row').toBe(false);
          expect(fullScreen.bar, 'the slim bar').toBe(true);
          expect(fullScreen.approveOn, 'Approve is pressable').toBe(true);
          expect(fullScreen.sameRow, 'the answers stand in one row').toBe(true);
          expect(fullScreen.inView, 'and in sight').toBe(true);
          expect(fullScreen.box, 'the message box is there').toBe(true);
          expect(fullScreen.barTop, `one slim line at the very top (${fullScreen.chain})`).toBeLessThanOrEqual(4);
          expect(fullScreen.barHeight, 'a finger high, no more').toBeLessThanOrEqual(46);
          expect(fullScreen.backHeight, 'Back is a finger high to press').toBeGreaterThanOrEqual(44);
          expect(fullScreen.list, 'the list of ferrets goes too').toBe(false);
          if (cell.width >= 768) {
            expect(fullScreen.text.width, 'the text is no wider than is good to read').toBeLessThanOrEqual(760);
            expect(
              Math.abs(fullScreen.text.gapLeft - fullScreen.text.gapRight),
              'and stands in the middle',
            ).toBeLessThanOrEqual(2);
            expect(fullScreen.text.footWidth, 'the message box has the same width').toBeLessThanOrEqual(760);
          }
          // What stands BESIDE the item in its page gives way too (a topic line over it, the folds under the text): a copy of both is put in, in the page's own classes.
          const beside = await page.evaluate(() => {
            const item = document.querySelector('.fy-item');
            const parts = item?.parentElement;
            if (item === null || parts === null || parts === undefined) return null;
            const line = document.createElement('p');
            line.className = 'fy-item__line fy-item__topic';
            line.setAttribute('data-item-topic', 'open');
            line.textContent = 'On the topic The plan of the week #T28.';
            const below = document.createElement('div');
            below.className = 'fy-item-below';
            below.textContent = 'Tasks';
            parts.insertBefore(line, item);
            item.after(below);
            const high = (element: Element) => Math.round(element.getBoundingClientRect().height);
            return { line: high(line), below: high(below) };
          });
          expect(beside, 'the topic line and the folds are 0 high in full screen').toEqual({ line: 0, below: 0 });
          await run.shot(page, `full-screen-${String(cell.width)}-${cell.mode}`);
          // A connection line hangs below the slim bar, never on Back (the bar is the real one's classes, hung by script in the real strip).
          /** Where a line in the middle of the text stands: read a little way down, as a reader does. */
          const lineRead = () =>
            page.evaluate(async () => {
              await new Promise(done => requestAnimationFrame(() => setTimeout(done, 0)));
              const all = document.querySelectorAll('.fy-item__panel h2');
              return Math.round(all[6]?.getBoundingClientRect().top ?? -1);
            });
          await page.evaluate(() => {
            const line = document.querySelectorAll('.fy-item__panel h2')[6];
            // A reader's wheel: until then the item holds the line that was on top when full screen was pressed.
            line?.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
            line?.scrollIntoView({ block: 'center' });
          });
          const stood = await lineRead();
          expect(stood, 'the line is in sight').toBeGreaterThan(44);
          const hangLine = () =>
            page.evaluate(() => {
              const bar = document.createElement('div');
              bar.className = 'fy-dead__bar';
              bar.setAttribute('data-test-bar', '');
              bar.innerHTML =
                '<p class="fy-dead__line">Laptop has not answered since 3:42 PM.</p><button type="button" class="fy-dead__x" aria-label="Hide">x</button>';
              document.querySelector('[data-slot="status-float"]')?.append(bar);
            });
          await hangLine();
          expect(await lineRead(), 'the line read stands still when the connection goes').toBe(stood);
          const backReaches = await page.evaluate(() => {
            const button = document.querySelector('[data-item-full]');
            if (button === null) return false;
            const box = button.getBoundingClientRect();
            const at = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
            return at !== null && button.contains(at);
          });
          expect(backReaches, 'the connection line hangs below the slim bar: Back takes the press').toBe(true);
          await page.evaluate(() => document.querySelector('[data-test-bar]')?.remove());
          expect(await lineRead(), 'and when it is back').toBe(stood);
          // Left while the line is there: the room under the slim bar goes with full screen.
          await hangLine();
          await lineRead();
          await page.keyboard.press('Escape');
          await settled(page, { within: 10_000 });
          const room = await page.evaluate(() => {
            const bar = document.querySelector<HTMLElement>('[data-item-full-bar]');
            return bar === null ? 'no bar' : bar.style.marginBlockEnd;
          });
          expect(room, 'no room is left under the bar in the row of tabs').toBe('');
          await page.evaluate(() => document.querySelector('[data-test-bar]')?.remove());
          await lineRead();
          const back = await read();
          expect(back.head && back.tabs, 'Escape brings the item back').toBe(true);
          expect(back.list || cell.width < 768, 'and the list of ferrets as it was').toBe(true);
          expect(await typed(), 'what was typed stays').toContain('my words');
          // The phone's back does the same.
          await page.locator('[data-item-full="off"]').click();
          await settled(page, { within: 10_000 });
          await page.goBack();
          await settled(page, { within: 10_000 });
          expect((await read()).head, 'the phone’s back returns to the item').toBe(true);
        });
      });
  });
};
