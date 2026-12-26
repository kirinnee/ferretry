import { describe, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);
const scene = visualScene({ entry: new URL('./fixtures/zz-held-set-scene.tsx', import.meta.url).pathname });
const dir = process.env.FY_HELDSET_JPG_DIR ?? '';

describe('the list card, pictures', () => {
  for (const [width, height] of [[390, 900], [1280, 800]] as const)
    for (const mode of ['light', 'dark'] as const)
      for (const marks of ['0', '1'] as const)
        it(`${width} ${mode} marks=${marks}`, () =>
          scene.open({ width, height, scheme: mode }, async (page, run) => {
            await run.goto(`/?mode=${mode}&marks=${marks}`);
            await page.waitForSelector('[data-scene-ready]');
            await settled(page);
            if (dir !== '') {
              mkdirSync(dir, { recursive: true });
              await page.screenshot({ path: `${dir}/${width}-${mode}-${marks === '1' ? 'marks' : 'plain'}.jpg`, type: 'jpeg', quality: 60, fullPage: true });
            }
          }));
});
