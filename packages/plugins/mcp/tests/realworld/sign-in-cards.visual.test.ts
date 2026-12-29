import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);
const scene = visualScene({ entry: './fixtures/sign-in-cards-scene.tsx', from: import.meta.dir, shots: 'SIGNIN_CARDS' });

describe('the three sign-in cards in a real browser', () => {
  for (const scheme of ['dark', 'light'] as const)
    for (const width of [390, 1280])
      for (const long of [false, true])
        it(`${scheme} ${width}${long ? ' long name' : ''}`, () =>
          scene.open({ width, height: 800, scheme }, async (page, run) => {
            await run.goto(`/?theme=studio-${scheme}${long ? '&long=1' : ''}`);
            await page.waitForSelector('[data-card]', { timeout: 60_000 });
            await settled(page);
            const cards = await page.locator('[data-card]').count();
            expect(cards).toBe(3);
            const scroll = await page.evaluate(() => document.documentElement.scrollWidth);
            expect(scroll, 'no sideways scroll').toBeLessThanOrEqual(width);
            const buttons = await page.locator('[data-card] button').evaluateAll(els => els.map(el => Math.round(el.getBoundingClientRect().height)));
            console.log(`BUTTONS ${scheme} ${width}${long ? ' long' : ''}: ${JSON.stringify(buttons)}`);
            await run.shot(page, `${scheme}-${width}${long ? '-long' : ''}`);
            expect(run.errors).toEqual([]);
          }));
});
