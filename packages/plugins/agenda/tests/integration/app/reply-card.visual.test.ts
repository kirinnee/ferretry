import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/reply-card-scene.tsx', from: import.meta.dir, shots: 'REPLY' });

describe('the Board press card among its neighbours', () => {
  for (const width of [390, 1280]) {
    for (const mode of ['light', 'dark']) {
      for (const kind of ['commit', 'commit0']) {
        it(`${kind} at ${width} ${mode}`, () =>
          scene.open({ width, scheme: mode as 'light' | 'dark' }, async (page, run) => {
            await run.goto(`/?theme=watercolour-${mode}&case=${kind}`);
            await page.waitForSelector('.fy-agenda-msg');
            await settled(page);
            await run.shot(page, `${kind}-${width}-${mode}`);
            expect(run.errors).toEqual([]);
          }));
      }
    }
  }
});
