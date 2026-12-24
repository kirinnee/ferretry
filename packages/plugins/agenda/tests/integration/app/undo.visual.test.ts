/** Remove, then Undo, at 390 px: the line and its button are on the screen after the press, the button is a 44 px target, and Undo brings the words back. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/undo-scene.tsx', from: import.meta.dir, shots: 'UNDO' });

const CASES = [
  { mode: 'open', words: '[data-left-words]', remove: '[data-left-words] [data-left-remove]' },
  { mode: 'closed', words: '[data-ask-unsent]', remove: '[data-ask-unsent-remove]' },
] as const;

describe('Remove and Undo (390 px)', () => {
  for (const { mode, words, remove } of CASES)
    for (const [scheme, theme] of [
      ['light', 'studio-light'],
      ['dark', 'studio-dark'],
    ] as const)
      it(`${mode} page: Undo is on the screen and 44 px after Remove, and brings the words back (${scheme})`, () =>
        scene.open({ width: 390, height: 700, scheme }, async (page, run) => {
          await run.goto(`/?mode=${mode}&theme=${theme}`);
          try {
            await page.waitForSelector(words, { timeout: 8000 });
          } catch (failure) {
            console.log('DBG body: ' + ((await page.textContent('body')) ?? '').slice(0, 700).replace(/\s+/g, ' '));
            console.log('DBG errors: ' + JSON.stringify(run.errors).slice(0, 600));
            throw failure;
          }
          await settled(page);
          await run.shot(page, `undo-1-${mode}-${scheme}`);
          await page.click(remove);
          await page.waitForSelector('[data-left-undo-button]');
          await settled(page);
          await run.shot(page, `undo-2-removed-${mode}-${scheme}`);
          const box = await page.evaluate(() => {
            const rect = document.querySelector('[data-left-undo-button]')?.getBoundingClientRect();
            return rect === undefined
              ? null
              : { width: rect.width, height: rect.height, top: rect.top, bottom: rect.bottom, inner: window.innerHeight };
          });
          expect(box, 'the Undo button exists').not.toBeNull();
          expect(box?.height ?? 0, 'at least 44 px high').toBeGreaterThanOrEqual(44);
          expect(box?.width ?? 0, 'at least 44 px wide').toBeGreaterThanOrEqual(44);
          expect(box?.top ?? -1, 'its top is on the screen').toBeGreaterThanOrEqual(0);
          expect(box?.bottom ?? 9999, 'its bottom is on the screen').toBeLessThanOrEqual(box?.inner ?? 0);
          expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
          await page.click('[data-left-undo-button]');
          await page.waitForSelector(words);
          await settled(page);
          await run.shot(page, `undo-3-back-${mode}-${scheme}`);
          expect(await page.locator('[data-left-undo]').count()).toBe(0);
          expect(run.errors).toEqual([]);
        }));
});
