/** SCRATCH (not committed): the g-budget-* pictures of round 3. FY_BUDGET_SHOTS_DIR=<dir> */
import { describe, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/zz-budget-scene.tsx', from: import.meta.dir, shots: 'BUDGET' });
const sceneNames = ['heldzone', 'heldboth', 'conflict'] as const;

describe('budget pictures', () => {
  for (const width of [390, 1280])
    for (const mode of ['light', 'dark'] as const)
      for (const name of sceneNames)
        it(`${name} ${width} ${mode}`, () =>
          scene.open({ width, scheme: mode, height: width === 390 ? 1180 : 820 }, async (page, run) => {
            await run.goto(`/?scene=${name}&theme=studio-${mode}`);
            await page.waitForSelector('[data-budget-editor="claude-personal"]');
            await settled(page);
            const field = (key: string) =>
              page.locator(`[data-budget-editor="claude-personal"] [data-budget-input="${key}"]`);
            const press = async (label: string) => {
              await page.locator('[data-budget-editor="claude-personal"] button', { hasText: label }).first().click();
              await settled(page);
              await page.waitForTimeout(300);
            };
            if (name === 'heldzone' || name === 'heldboth') await field('dailyHard').fill('90');
            else await field('weeklyHard').fill('250');
            await press('Save budget');
            await page.addStyleTag({ content: '[data-budget-editor="claude-work"]{display:none}' });
            await run.shot(page, `g-budget-${name}-${width}-${mode}`, { fullPage: true });
          }));
});
