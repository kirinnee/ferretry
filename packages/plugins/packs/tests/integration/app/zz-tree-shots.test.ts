import { describe, expect, it } from 'bun:test';
import { visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/pack-page-scene.tsx', from: import.meta.dir, shots: 'PACKPAGE' });
describe('the downwards pictures', () => {
  it(
    'takes them',
    () =>
      scene.open({ width: 1280, scheme: 'light' }, async (page, run) => {
        const cases = [
          { name: 'd-a-folded-4', query: 'n=4&deep=1', push: 0 },
          { name: 'd-b-two-open-long', query: 'n=7&deep=1&longbranch=1', push: 2 },
          { name: 'd-c-twenty', query: 'n=20', push: 0 },
          { name: 'd-d-long-open', query: 'n=7&deep=1&longbranch=1', push: 1 },
        ];
        for (const c of cases) {
          await page.setViewportSize({ width: 1280, height: 900 });
          await run.goto(`/?${c.query}`);
          await page.waitForSelector('[data-pack-canvas]', { timeout: 20000 });
          await page.evaluate(() => document.fonts.ready);
          await page.waitForTimeout(500);
          const folds = page.locator('[data-pack-fold]', { hasText: '+' });
          for (let i = 0; i < c.push; i += 1) {
            await folds.first().click();
            await page.waitForTimeout(500);
          }
          await run.shot(page, c.name, { fullPage: true });
        }
        expect(run.errors).toEqual([]);
      }),
    120_000,
  );
  it(
    'takes the phone',
    () =>
      scene.open(
        { width: 390, scheme: 'light' },
        async (page, run) => {
          await page.setViewportSize({ width: 390, height: 844 });
          await run.goto('/?n=4&deep=1');
          await page.waitForSelector('[data-pack-canvas]', { timeout: 20000 });
          await page.evaluate(() => document.fonts.ready);
          await page.waitForTimeout(500);
          await run.shot(page, 'd-e-phone-touch', { fullPage: true });
          expect(run.errors).toEqual([]);
        },
        { context: { hasTouch: true, isMobile: true, deviceScaleFactor: 2 } },
      ),
    120_000,
  );
});
