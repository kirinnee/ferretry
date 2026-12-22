/** THROWAWAY: the Helpers page in three states, 390 and 1280, light and dark, Studio and Gen Z. Pictures only. */
import { describe, expect, it } from 'bun:test';
import { visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/helpers-scene.tsx', from: import.meta.dir, shots: 'HELPERS' });
describe('helpers pictures', () => {
  for (const width of [390, 1280])
    for (const scheme of ['light', 'dark'] as const)
      for (const [style, palette] of [['studio', 'studio'], ['genz', 'vaporwave']] as const)
        for (const state of ['none', 'finished', 'working'])
          it(`${width} ${scheme} ${style} ${state}`, () =>
            scene.open({ width, scheme }, async (page, run) => {
              await run.goto(`/?theme=${palette}-${scheme}&style=${style}&state=${state}`);
              await page.waitForSelector('[data-helper-pack]');
              await run.shot(page, `${width}-${scheme}-${style}-${state}`);
              expect(run.errors).toEqual([]);
            }));
});
