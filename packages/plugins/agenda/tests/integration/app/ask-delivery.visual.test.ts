/** The line about an answer's delivery on the whole ask page, drawn under "Answered", whole at 390 and 1280. `FY_ASK_DELIVERY_SHOTS_DIR` keeps the pictures. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/ask-delivery-scene.tsx', from: import.meta.dir, shots: 'ASK_DELIVERY' });
const CELLS = [390, 1280].flatMap(width =>
  (['light', 'dark'] as const).flatMap(scheme =>
    (['waits', 'arrived', 'lost', 'none'] as const).map(line => ({ width, scheme, line })),
  ),
);

describe('the delivery line under Answered', () => {
  for (const cell of CELLS) {
    const name = `${cell.width}-${cell.scheme}-${cell.line}`;
    it(`is whole under "Answered" (${name})`, () =>
      scene.open({ width: cell.width, scheme: cell.scheme }, async (page, run) => {
        await run.goto(`/?theme=studio-${cell.scheme}&line=${cell.line}&title=long`);
        await page.waitForSelector('[data-ask-closed]');
        await settled(page);
        await run.shot(page, `ask-${name}`);
        expect(await page.textContent('[data-ask-closed]')).toBe('Answered');
        const line = await page.locator('[data-ask-delivery]').count();
        expect(line).toBe(cell.line === 'none' ? 0 : 1);
        const facts = await page.evaluate(() => {
          const el = document.querySelector<HTMLElement>('[data-ask-delivery]');
          if (el === null) return null;
          const box = el.getBoundingClientRect();
          return { clipped: el.scrollWidth > el.clientWidth + 1, inside: box.left >= 0 && box.right <= window.innerWidth };
        });
        if (cell.line !== 'none') expect(facts).toEqual({ clipped: false, inside: true });
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
          'nothing scrolls sideways',
        ).toBe(true);
        expect(run.errors).toEqual([]);
      }));
  }
});
