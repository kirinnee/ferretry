import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/names-shot-scene.tsx', from: import.meta.dir, shots: 'NAMES' });
describe('the add-account name placeholder', () => {
  for (const width of [390, 1280] as const)
    for (const scheme of ['light', 'dark'] as const)
      it(`shows the invented example (${width}, ${scheme})`, () =>
        scene.open({ width, scheme }, async (page, run) => {
          await run.goto(`/?theme=studio-${scheme}`);
          await page.waitForSelector('[data-accounts-add-open]');
          await page.locator('[data-accounts-add-open]').click();
          await page.waitForSelector('[data-accounts-new-label]');
          expect(await page.locator('[data-accounts-new-label]').getAttribute('placeholder')).toBe('GitHub (sam-oss)');
          await page.locator('[data-accounts-new-label]').scrollIntoViewIfNeeded();
          await settled(page);
          await run.shot(page, `accounts-${width}-${scheme}`);
          expect(run.errors).toEqual([]);
        }));
});
