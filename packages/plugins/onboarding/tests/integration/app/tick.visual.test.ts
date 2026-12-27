/** Throwaway: the Ready row's circle, before and after. */
import { describe, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/tick-scene.tsx', from: import.meta.dir, shots: 'TICKPICS' });
describe('tick', () => {
  for (const fix of ['0', '1'])
    it(`fix ${fix}`, () =>
      scene.open({ width: 520, height: 420, mode: 'light' as const }, async (page, run) => {
        await page.setViewportSize({ width: 520, height: 420 });
        await run.goto(`/?theme=watercolour-light&fix=${fix}`);
        await page.waitForSelector('[data-scene-ready]');
        await page.waitForTimeout(700);
        await settled(page);
        await run.shot(page, `tick-${fix}`, { fullPage: false });
      }));
});
