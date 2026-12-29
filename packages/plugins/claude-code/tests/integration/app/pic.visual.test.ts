import { it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';
const scene = visualScene({ entry: './fixtures/pic-scene.tsx', from: import.meta.dir, shots: 'SECONDYES' });
for (const width of [390, 1280])
  for (const scheme of ['light', 'dark'] as const)
    for (const view of ['card'])
      it(`${width} ${scheme} ${view}`, () =>
        scene.open({ width, scheme }, async (page, run) => {
          await run.goto(`/?theme=paint-${scheme}&view=${view}`);
          await page.waitForSelector('[data-permission-option="2"]');
          await settled(page);
          await page.screenshot({ path: `/home/kirin/runs/fermin-second-yes-3/${width}-${scheme}.png`, type: 'jpeg', quality: 55, clip: { x: 0, y: 0, width, height: width === 390 ? 560 : 400 } });
        }), 120_000);
