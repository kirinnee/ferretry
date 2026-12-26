/**
 * J11, THE MESSAGE BOX ON A PHONE, measured in a real browser over the real app (`fixtures/mobile-scene.tsx`, ferret "zoe"): the text takes
 * the whole width on top and ALL the buttons stand in ONE row under it (attach and the mic at the left, Interrupt & send and Send at the
 * right), also while the box is empty. Nothing switches while typing: the text element is the same, focus and cursor stay, and the box
 * grows only by the lines of text. It holds with five buttons (`?busy=zoe`: a ferret at work) and in a folded cover's 344 px. The big screen
 * keeps its one row. Set FY_BOXUNDER_SHOTS_DIR to keep pictures.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Page } from 'playwright-core';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);
const scene = visualScene({
  entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'BOXUNDER',
});

interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}
interface Read {
  readonly row: Box;
  readonly field: Box;
  readonly buttons: readonly Box[];
  readonly sameNode: boolean;
  readonly focused: boolean;
  readonly cursor: number;
  readonly length: number;
}

const read = (page: Page): Promise<Read> =>
  page.evaluate((): Read => {
    const form = document.querySelector('.fy-composer');
    const row = form?.querySelector('.fy-composer-row');
    const field = form?.querySelector<HTMLElement>('.fy-composer-input-layer :is(textarea, .fy-live-editor)');
    if (row === null || row === undefined || field === null || field === undefined) throw new Error('no message box');
    const box = (el: Element): Box => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    };
    return {
      row: box(row),
      field: box(field),
      buttons: [...row.querySelectorAll<HTMLElement>('button')]
        .filter(b => b.getBoundingClientRect().width > 0)
        .map(box),
      sameNode: field.dataset.mark === 'kept',
      focused: document.activeElement === field,
      cursor: field instanceof HTMLTextAreaElement ? field.selectionStart : (window.getSelection()?.anchorOffset ?? 0),
      length: field instanceof HTMLTextAreaElement ? field.value.length : (field.textContent ?? '').length,
    };
  });

const CELLS = [
  { name: '390', width: 390, height: 844, busy: false },
  { name: '390-busy', width: 390, height: 844, busy: true },
  { name: '344-busy', width: 344, height: 800, busy: true },
] as const;
const THREE_LINES =
  'First a sentence that is long enough to need a line of its own on a phone, and then a second one that is just as long as the first, so that three lines are reached.';

describe('the message box on a phone: the buttons stand under the text (J11)', () => {
  for (const cell of CELLS)
    it(`${cell.name}: empty, one line and three lines all have the text on top and every button in one row under it`, () =>
      scene.open({ width: cell.width, height: cell.height, scheme: 'dark' }, async (page, run) => {
        await run.goto(
          `/d/ws/ferrets/zoe/chat?theme=studio-dark&style=paint&palette=watercolour&mode=dark${cell.busy ? '&busy=zoe' : ''}`,
        );
        await page.waitForSelector('[data-composer-send]', { timeout: 60_000 });
        await settled(page);
        const field = page.locator('.fy-composer-input-layer :is(textarea, .fy-live-editor)');
        await field.evaluate(node => {
          (node as HTMLElement).dataset.mark = 'kept';
        });

        const check = (state: string, r: Read, rowBefore?: Read): void => {
          expect(r.buttons.length, `${state}: buttons`).toBeGreaterThanOrEqual(cell.busy ? 5 : 3);
          // The text is on top over the whole width; every button is under it, in ONE row.
          expect(r.field.w, `${state}: the text has the whole width`).toBeGreaterThan(r.row.w * 0.85);
          expect(
            r.buttons.every(b => b.y >= r.field.y + r.field.h - 2),
            `${state}: every button is under the text`,
          ).toBe(true);
          expect(new Set(r.buttons.map(b => Math.round(b.y))).size, `${state}: one row of buttons`).toBe(1);
          for (const b of r.buttons) {
            expect(b.x, `${state}: inside at the left`).toBeGreaterThanOrEqual(r.row.x);
            expect(b.x + b.w, `${state}: inside at the right`).toBeLessThanOrEqual(r.row.x + r.row.w + 0.5);
            expect(b.h, `${state}: a finger-sized target`).toBeGreaterThanOrEqual(36);
          }
          if (rowBefore !== undefined) {
            // Same places left and right, whatever is typed.
            expect(
              Math.abs(Math.min(...r.buttons.map(b => b.x)) - Math.min(...rowBefore.buttons.map(b => b.x))),
            ).toBeLessThanOrEqual(1);
            expect(
              Math.abs(Math.max(...r.buttons.map(b => b.x + b.w)) - Math.max(...rowBefore.buttons.map(b => b.x + b.w))),
            ).toBeLessThanOrEqual(1);
          }
        };

        const empty = await read(page);
        check('empty', empty);
        await run.shot(page, `under-${cell.name}-1-empty`);
        await field.click();
        await page.keyboard.type('Hi, one line', { delay: 3 });
        const one = await read(page);
        check('one line', one, empty);
        // No jump under the finger: the buttons do not move when typing begins.
        expect(
          Math.abs((one.buttons[0]?.y ?? 0) - (empty.buttons[0]?.y ?? 0)),
          'the buttons stay where they are for one line',
        ).toBeLessThanOrEqual(1);
        for (let i = 0; i < 'Hi, one line'.length; i += 1) await page.keyboard.press('Backspace');
        await page.keyboard.type(THREE_LINES, { delay: 0 });
        const three = await read(page);
        check('three lines', three, empty);
        expect(three.sameNode, 'the same text element, never remounted').toBe(true);
        expect(three.focused, 'focus stays').toBe(true);
        expect(three.row.h, 'the box grows by the lines of text').toBeGreaterThan(one.row.h);
        await run.shot(page, `under-${cell.name}-2-three-lines`);
        process.stdout.write(
          `BOXUNDER ${cell.name}: empty ${Math.round(empty.row.h)} px, one line ${Math.round(one.row.h)} px, three lines ${Math.round(three.row.h)} px, ${three.buttons.length} buttons\n`,
        );
      }));

  it('the big screen keeps its one row: the buttons stand beside the text', () =>
    scene.open({ width: 1_440, height: 900, scheme: 'dark' }, async (page, run) => {
      await run.goto('/d/ws/ferrets/zoe/chat?theme=studio-dark&style=paint&palette=watercolour&mode=dark');
      await page.waitForSelector('[data-composer-send]', { timeout: 60_000 });
      await settled(page);
      const r = await read(page);
      expect(r.buttons.every(b => b.y + b.h > r.field.y && b.y < r.field.y + r.field.h)).toBe(true);
    }));
});
