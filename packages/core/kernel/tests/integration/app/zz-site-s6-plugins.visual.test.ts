/** THROWAWAY (website pictures): segment 6, Settings > Plugins. */
import { describe, it } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
const scene = visualScene({ entry: 'fixtures/zz-site-s6-plugins-scene.tsx', from: import.meta.dir });
describe('plugins', () => {
  for (const [width] of [[390], [1280]] as const)
    for (const scheme of ['light', 'dark'] as const)
      for (const view of ['list', 'confirm', 'restart'] as const)
        it(`${view} ${width} ${scheme}`, () =>
          scene.open({ width, height: 1400, scheme }, async (page, run) => {
            await mkdir(OUT, { recursive: true });
            await run.goto(`/?theme=studio-${scheme}&view=${view}`);
            await page.waitForSelector('[data-scene-ready] *');
            await settled(page);
            await page.waitForTimeout(500);
            const loc = page.locator('[data-scene-ready]');
            const box = await loc.boundingBox();
            const png = await loc.screenshot();
            await writeFile(join(OUT, `plugins-${view}-${width}-${scheme}.png`), png);
            console.log(`SHOT plugins-${view}-${width}-${scheme} css ${Math.round(box?.width ?? 0)}x${Math.round(box?.height ?? 0)} png ${png.length} errors ${JSON.stringify(run.errors)}`);
          }));
});
