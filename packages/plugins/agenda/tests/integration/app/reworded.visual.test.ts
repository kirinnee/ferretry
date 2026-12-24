/** A reworded question, short form and long form with a pick, at 390 and 1280, light and dark: his words stay beside the new question. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/reworded-scene.tsx', from: import.meta.dir, shots: 'REWORDED' });

describe('words kept for a reworded question', () => {
  for (const kind of ['short', 'long'] as const)
    for (const width of [390, 1280])
      for (const scheme of ['light', 'dark'] as const)
        it(`${kind} form, ${width} px, ${scheme}`, () =>
          scene.open({ width, height: width === 390 ? 1500 : 1100, scheme }, async (page, run) => {
            await run.goto(`/?kind=${kind}&theme=studio-${scheme}`);
            await page.waitForSelector('[data-left-words]', { timeout: 10_000 });
            await settled(page);
            await run.shot(page, `reworded-${kind}-${width}-${scheme}`);
            const m = await page.evaluate(() => {
              const blocks = [...document.querySelectorAll('[data-left-words]')];
              const small = [...document.querySelectorAll('[data-left-words] button')].filter(
                each => (each as HTMLElement).getBoundingClientRect().height < 43,
              ).length;
              const box = (blocks[0] as HTMLElement | undefined)?.getBoundingClientRect();
              return {
                count: blocks.length,
                text: blocks.map(each => each.textContent ?? '').join(' | '),
                small,
                overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
                left: box === undefined ? null : box.left,
                right: box === undefined ? null : box.right,
                width: window.innerWidth,
                checked: document.querySelectorAll('[data-form-field="restart"] [aria-pressed="true"], [data-section="colour"] input:checked').length,
              };
            });
            expect(m.count).toBeGreaterThan(0);
            expect(m.text).toContain(kind === 'short' ? 'Restart at night?' : 'The colour');
            expect(m.text).toContain(kind === 'short' ? 'Yes' : 'Red');
            expect(m.small, 'every control is at least 44 px').toBe(0);
            expect(m.overflow, 'nothing overflows sideways').toBe(false);
            expect((m.right as number) <= m.width + 1 && (m.left as number) >= -1, 'the block is inside the screen').toBe(true);
            expect(m.checked, 'his words are never filled in as the answer').toBe(0);
            expect(run.errors).toEqual([]);
          }));
});
