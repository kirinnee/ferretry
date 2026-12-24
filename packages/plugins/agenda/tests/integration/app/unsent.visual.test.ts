/** Words typed here and never sent, on a page answered elsewhere: seen at 390 px, light and dark; Copy and Remove work; every control is 44 px. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/unsent-scene.tsx', from: import.meta.dir, shots: 'UNSENT' });

describe('words not sent (390 px)', () => {
  for (const [scheme, theme, kind] of [['light', 'studio-light', 'short'], ['dark', 'studio-dark', 'short'], ['light', 'studio-light', 'long'], ['dark', 'studio-dark', 'long']] as const) {
    it(`shows them, copies them and removes them (${kind} form, ${scheme})`, () =>
      scene.open({ width: 390, scheme }, async (page, run) => {
        await run.goto(`/?theme=${theme}&kind=${kind}`);
        await page.waitForSelector('[data-ask-unsent]');
        await settled(page);
        await run.shot(page, `unsent-${kind}-1-${scheme}`);
        const text = await page.locator('[data-ask-unsent]').innerText();
        expect(text).toContain('You had started an answer here. It was not sent:');
        expect(text).toContain(kind === 'long' ? 'hinges oiled' : 'Please keep the job away from the quiet hours');
        expect(text, 'the message box keeps its own words: not repeated in the block').not.toContain('away until Monday');
        const sideways = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
        expect(sideways, 'nothing overflows sideways').toBe(false);
        const small = await page.evaluate(() =>
          [...document.querySelectorAll('[data-ask-unsent] button')].filter(b => b.getBoundingClientRect().height < 44).length,
        );
        expect(small, 'buttons under 44 px').toBe(0);
        await page.evaluate(() => {
          Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => undefined } });
        });
        await page.locator('[data-ask-unsent] button', { hasText: 'Copy' }).click();
        await page.waitForFunction(() => document.querySelector('[data-ask-unsent]')?.textContent?.includes('Copied') === true);
        await run.shot(page, `unsent-${kind}-2-copied-${scheme}`);
        await page.click('[data-ask-unsent-remove]');
        await page.waitForFunction(() => document.querySelector('[data-ask-unsent]') === null);
        await settled(page);
        await run.shot(page, `unsent-${kind}-3-removed-${scheme}`);
        expect(run.errors).toEqual([]);
      }));
  }
});
