import { describe, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/picture-scene.tsx', from: import.meta.dir, shots: 'PICTURE' });
const CASES = ['one', 'three', 'alone', 'pdf', 'gone', 'answer', 'way'];

describe('P1 pictures (throwaway)', () => {
  for (const width of [390, 1280])
    for (const scheme of ['light', 'dark'] as const)
      it(`${width} ${scheme}`, () =>
        scene.open({ width, scheme }, async (page, run) => {
          for (const only of CASES) {
            await run.goto(`/?theme=studio-${scheme}&only=${only}`);
            await page.waitForSelector('[data-scene-ready]', { timeout: 15_000 });
            await settled(page);
            await page.waitForTimeout(700);
            await run.shot(page, `${only}-${width}-${scheme}`);
          }
        }));
});
