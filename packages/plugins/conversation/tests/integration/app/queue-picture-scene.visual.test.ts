import { describe, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/queue-picture-scene.tsx', from: import.meta.dir, shots: 'QPIC' });

describe('P1 piece 2 queue pictures (throwaway)', () => {
  for (const width of [390, 1280])
    for (const scheme of ['light', 'dark'] as const)
      it(`${width} ${scheme}`, () =>
        scene.open({ width, scheme }, async (page, run) => {
          for (const only of ['picture', 'pdf', 'first', 'edit']) {
            await run.goto(`/?theme=studio-${scheme}&only=${only === 'edit' ? 'picture' : only}`);
            await page.waitForSelector('[data-scene-ready] [data-queue-row]', { timeout: 15_000 });
            await settled(page);
            if (only === 'edit') await page.getByRole('button', { name: 'Edit', exact: true }).click();
            await page.waitForTimeout(700);
            await run.shot(page, `${only}-${width}-${scheme}`);
          }
        }));
});
