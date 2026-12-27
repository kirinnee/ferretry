/** Throwaway: the Ready row's circle, before and after. */
import { describe, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/tick-scene.tsx', from: import.meta.dir, shots: 'TICKPICS' });
describe('tick', () => {
  for (const theme of ['light', 'dark'])
    for (const fix of ['0', '1'])
      it(`${theme} fix ${fix}`, () =>
        scene.open({ width: 390, height: 700, mode: theme as 'light' | 'dark' }, async (page, run) => {
          await page.setViewportSize({ width: 390, height: 700 });
          await run.goto(`/?theme=watercolour-${theme}&fix=${fix}`);
          await page.waitForSelector('[data-scene-ready]');
          await page.waitForTimeout(700);
          await settled(page);
          await run.shot(page, `tick-${theme}-${fix}`, { fullPage: false });
        }));
});
