/** SCRATCH (not committed): the k-budget-keep-* pictures. FY_BUDGET_SHOTS_DIR=<dir> */
import { describe, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/zz-budget-scene.tsx', from: import.meta.dir, shots: 'BUDGET' });

describe('budget keep pictures', () => {
  for (const width of [390, 1280])
    for (const mode of ['light', 'dark'] as const)
      it(`keep ${width} ${mode}`, () =>
        scene.open({ width, scheme: mode, height: width === 390 ? 1180 : 820 }, async (page, run) => {
          await run.goto(`/?scene=keep&theme=studio-${mode}`);
          await page.waitForSelector('[data-budget-editor="claude-personal"] [data-budget-keep]');
          await settled(page);
          await page.addStyleTag({ content: '[data-budget-editor="claude-work"]{display:none}' });
          await run.shot(page, `k-budget-keep-${width}-${mode}`, { fullPage: true });
        }));
});
