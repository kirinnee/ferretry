import { describe, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/gh-scene.tsx', from: import.meta.dir, shots: 'GHPICS' });
const CELLS = [
  { width: 390, height: 844, scheme: 'light' as const, mode: 'light' as const },
  { width: 1280, height: 720, scheme: 'dark' as const, mode: 'dark' as const },
];
const SHOTS: readonly { name: string; query: string; pick?: boolean }[] = [
  { name: 'setup-empty', query: 'view=setup&accounts=0' },
  { name: 'setup-one-account', query: 'view=setup&accounts=1' },
  { name: 'new-project-norepo-pick', query: 'view=new&accounts=1&repos=0', pick: true },
  { name: 'new-project-noaccount', query: 'view=new&accounts=0&repos=0' },
];
describe('GitHub pictures (throwaway)', () => {
  for (const cell of CELLS)
    for (const shot of SHOTS)
      it(`${shot.name} ${cell.width}-${cell.scheme}`, () =>
        scene.open(cell, async (page, run) => {
          await run.goto(`/?theme=watercolour-${cell.scheme}&${shot.query}`);
          await page.waitForSelector('[data-scene-ready] *', { timeout: 15_000 });
          await page.waitForTimeout(700);
          await settled(page);
          if (shot.pick) {
            await page.locator('[role="radio"]').first().click();
            await settled(page);
          }
          await run.shot(page, `${shot.name}-${cell.width}-${cell.scheme}`, { fullPage: false });
        }));
});
