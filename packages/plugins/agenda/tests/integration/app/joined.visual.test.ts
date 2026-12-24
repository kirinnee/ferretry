/** The joined closed page at 390 and 1280, light and dark: What should change, the form's words, the left words; inside the screen, controls >= 44 px. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/joined-scene.tsx', from: import.meta.dir, shots: 'JOINED' });

describe('the closed page with every kind of kept words', () => {
  for (const width of [390, 1280])
    for (const scheme of ['light', 'dark'] as const)
      it(`${width} px, ${scheme}`, () =>
        scene.open({ width, height: width === 390 ? 1500 : 1100, scheme }, async (page, run) => {
          await run.goto(`/?theme=studio-${scheme}`);
          await page.waitForSelector('[data-ask-unsent]', { timeout: 10_000 });
          await settled(page);
          await run.shot(page, `joined-${width}-${scheme}`);
          const m = await page.evaluate(() => {
            const block = document.querySelector('[data-ask-unsent]') as HTMLElement;
            const lines = [...block.querySelectorAll('[data-ask-unsent-line]')].map(each => each.textContent ?? '');
            const small = [...block.querySelectorAll('button')].filter(each => each.getBoundingClientRect().height < 43).length;
            const box = block.getBoundingClientRect();
            return {
              lines,
              small,
              overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
              inside: box.left >= -1 && box.right <= window.innerWidth + 1,
            };
          });
          expect(m.lines[0]).toContain('What should change?');
          expect(m.lines[0]).toContain('Make the gate lower');
          expect(m.lines.join(' | ')).toContain('Which region?');
          expect(m.lines.join(' | ')).toContain('Typed for an earlier wording of “Restart at night?”:');
          expect(m.small, 'every control is at least 44 px').toBe(0);
          expect(m.overflow).toBe(false);
          expect(m.inside).toBe(true);
          expect(run.errors).toEqual([]);
        }));
});
