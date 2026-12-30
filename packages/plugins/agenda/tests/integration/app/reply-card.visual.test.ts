/** The owner's reply card in the chat: the question, the choices with the pressed one named in words, the fold, and the line that nothing was answered. */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(180_000);
const scene = visualScene({ entry: 'fixtures/reply-card-scene.tsx', from: import.meta.dir, shots: 'REPLY_CARD' });

const STATES = ['pressed', 'words', 'both', 'many', 'nomatch', 'nothing', 'form', 'burst', 'old', 'long'] as const;

describe('the reply card in the chat', () => {
  for (const width of [320, 390, 1280])
    for (const mode of ['light', 'dark'] as const)
      for (const state of STATES)
        it(`${state} at ${width} ${mode}`, () =>
          scene.open({ width, scheme: mode }, async (page, run) => {
            await run.goto(`/?theme=watercolour-${mode}&style=paint&state=${state}`);
            await page.waitForSelector('[data-agenda-message]');
            await settled(page);
            await run.shot(page, `reply-card-${state}-${width}-${mode}`);
            const seen = await page.evaluate(() => {
              const card = document.querySelector('.fy-agenda-msg') as HTMLElement;
              const rect = card.getBoundingClientRect();
              return { over: card.scrollWidth > card.clientWidth + 1, right: rect.right, view: window.innerWidth };
            });
            expect(seen.over, 'nothing runs out of the card').toBe(false);
            expect(seen.right, 'the card stays on the screen').toBeLessThanOrEqual(seen.view);
            expect(run.errors).toEqual([]);
          }));
});
