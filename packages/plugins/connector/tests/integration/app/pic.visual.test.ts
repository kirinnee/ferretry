import { it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';
const scene = visualScene({ entry: './fixtures/pic-scene.tsx', from: import.meta.dir, shots: 'MCPNAME' });
for (const width of [390, 1280])
  for (const scheme of ['light', 'dark'] as const)
    for (const view of ['on', 'off'])
      it(`${width} ${scheme} ${view}`, () =>
        scene.open({ width, scheme }, async (page, run) => {
          await run.goto(`/?theme=paint-${scheme}&view=${view}`);
          await page.waitForSelector('[data-settings="connector"]');
          await settled(page);
          await run.shot(page, `${width}-${scheme}-${view}`, { fullPage: true });
        }), 120_000);
