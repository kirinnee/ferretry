/** THROWAWAY (never in a PR branch): shots of the CI tab, old or new tree, by FY_H1PIC_SHOTS_DIR. */
import { describe, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/zz-ci-pic-scene.tsx', from: import.meta.dir, shots: 'H1PIC' });

describe('CI tab pictures', () => {
  for (const width of [390, 1280])
    for (const mode of ['light', 'dark'] as const)
      it(`${width} ${mode}`, () =>
        scene.open({ width, scheme: mode }, async (page, run) => {
          await run.goto(`/?mode=${mode}`);
          await page.waitForSelector('[data-scene-ready]');
          await settled(page);
          await page.waitForTimeout(600);
          await run.shot(page, `${width}-${mode}`);
        }));
});
