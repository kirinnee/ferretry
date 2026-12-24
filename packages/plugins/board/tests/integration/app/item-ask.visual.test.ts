/**
 * The newer-version line on the WHOLE ask page: scrolled, it stands at the foot of the sheet, whole, and the head (title, X) stays on top and
 * can be pressed. One-line and two-line titles, 390 and 1280, light and dark. `FY_ITEM_ASK_SHOTS_DIR` keeps the pictures.
 */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/item-ask-scene.tsx', from: import.meta.dir, shots: 'ITEM_ASK' });
const CELLS = [390, 1280].flatMap(width =>
  (['light', 'dark'] as const).flatMap(scheme => (['short', 'long'] as const).map(title => ({ width, scheme, title }))),
);

describe('the spec tab on the ask page', () => {
  for (const cell of CELLS) {
    const name = `${cell.width}-${cell.scheme}-${cell.title}`;
    it(`keeps the head on top and the newer-version line whole at the foot (${name})`, () =>
      scene.open({ width: cell.width, scheme: cell.scheme }, async (page, run) => {
        await run.goto(`/?theme=studio-${cell.scheme}&title=${cell.title}&newer=1`);
        await page.click('[data-item-tab="spec"]');
        await page.waitForSelector('[data-item-work="spec"]');
        await page.waitForSelector('[data-newer="3"]');
        await settled(page);
        await run.shot(page, `ask-top-${name}`);
        expect(await page.locator('.fy-item-work__approve, [data-approve]').count(), 'no Approve under a newer version').toBe(0);
        const found = await page.evaluate(() => {
          const sheet = document.querySelector<HTMLElement>('.fy-ask-sheet');
          if (sheet === null) return null;
          sheet.scrollTop = 900;
          return Math.round(sheet.scrollTop);
        });
        await settled(page);
        await run.shot(page, `ask-scrolled-${name}`);
        expect(found, 'the sheet really scrolled').toBeGreaterThan(200);
        const facts = await page.evaluate(() => {
          const rect = (el: Element) => el.getBoundingClientRect();
          const close = document.querySelector<HTMLElement>('[data-ask-close]');
          const head = document.querySelector<HTMLElement>('.fy-ask-head');
          const line = document.querySelector<HTMLElement>('[data-newer]');
          const sheet = document.querySelector<HTMLElement>('.fy-ask-sheet');
          if (close === null || head === null || line === null || sheet === null) return null;
          const hit = (el: HTMLElement) => {
            const box = rect(el);
            return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          };
          const lineBox = rect(line);
          const sheetBox = rect(sheet);
          return {
            xIsX: close.contains(hit(close)),
            headOnTop: head.contains(hit(head.querySelector<HTMLElement>('.fy-ask-page__title') ?? head)),
            lineHit: line.contains(hit(line)),
            lineInside: lineBox.top >= sheetBox.top && lineBox.bottom <= Math.min(sheetBox.bottom, window.innerHeight) + 1,
            lineBelowHead: lineBox.top >= rect(head).bottom - 1,
            headHeight: Math.round(rect(head).height),
            lineBox: { top: Math.round(lineBox.top), bottom: Math.round(lineBox.bottom) },
            sheet: { top: Math.round(sheetBox.top), bottom: Math.round(sheetBox.bottom) },
            view: window.innerHeight,
          };
        });
        expect(facts, JSON.stringify(facts)).not.toBeNull();
        expect(facts?.xIsX, `the X can be pressed: ${JSON.stringify(facts)}`).toBe(true);
        expect(facts?.headOnTop, `the title is on top: ${JSON.stringify(facts)}`).toBe(true);
        expect(facts?.lineHit, `the line is whole: ${JSON.stringify(facts)}`).toBe(true);
        expect(facts?.lineInside, `the line is inside the sheet: ${JSON.stringify(facts)}`).toBe(true);
        expect(facts?.lineBelowHead, `the line is under the head: ${JSON.stringify(facts)}`).toBe(true);
        expect(run.errors).toEqual([]);
      }));
  }
});
