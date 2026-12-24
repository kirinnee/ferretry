/** The WHOLE ask page of a to-do and a long form: no empty tinted bar under the item parts. Top and foot, 390 and 1280, light and dark. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/item-ask-scene.tsx', from: import.meta.dir, shots: 'ITEM_PARTS_ASK' });
const CELLS = [390, 1280].flatMap(width =>
  (['light', 'dark'] as const).flatMap(scheme => (['todo', 'long'] as const).map(kind => ({ width, scheme, kind }))),
);
describe('the whole ask page of the item parts', () => {
  for (const cell of CELLS) {
    const name = `${cell.kind}-${cell.width}-${cell.scheme}`;
    it(`has no empty tinted bar (${name})`, () =>
      scene.open({ width: cell.width, scheme: cell.scheme }, async (page, run) => {
        await run.goto(`/?theme=studio-${cell.scheme}&kind=${cell.kind}`);
        await page.waitForSelector('[data-item-parts], [data-item-sections], [data-step]');
        await settled(page);
        await run.shot(page, `ask-top-${name}`);
        const bars = await page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>('.fy-ask-need')]
            .map(el => ({ box: el.getBoundingClientRect(), shown: getComputedStyle(el).display !== 'none', kids: el.childNodes.length }))
            .filter(each => each.shown && each.kids === 0 && each.box.height > 0)
            .length,
        );
        expect(bars, 'an empty tinted bar is drawn').toBe(0);
        await page.evaluate(() => {
          const sheet = document.querySelector<HTMLElement>('.fy-ask-sheet');
          if (sheet !== null) sheet.scrollTop = sheet.scrollHeight;
          const main = document.querySelector<HTMLElement>('.fy-main');
          if (main !== null) main.scrollTop = main.scrollHeight;
        });
        await settled(page);
        await run.shot(page, `ask-foot-${name}`);
        expect(run.errors).toEqual([]);
      }));
  }
});
