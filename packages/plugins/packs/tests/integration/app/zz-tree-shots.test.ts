import { describe, expect, it } from 'bun:test';
import { visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/pack-page-scene.tsx', from: import.meta.dir, shots: 'PACKPAGE' });
const CASES = [
  { name: 'tree-1280-light-collapsed', width: 1280, query: 'n=4&deep=1', scheme: 'light' as const, act: 'none' },
  { name: 'tree-390-light-collapsed', width: 390, query: 'n=4&deep=1', scheme: 'light' as const, act: 'none' },
  { name: 'tree-1280-light-two-open', width: 1280, query: 'n=4&deep=1', scheme: 'light' as const, act: 'two' },
  { name: 'tree-1280-light-twenty', width: 1280, query: 'n=20', scheme: 'light' as const, act: 'none' },
  { name: 'tree-390-light-one-push', width: 390, query: 'n=4&deep=1', scheme: 'light' as const, act: 'one' },
  { name: 'tree-390-dark-collapsed', width: 390, query: 'n=4&deep=1&mode=dark', scheme: 'dark' as const, act: 'none' },
  { name: 'tree-1280-light-dragged', width: 1280, query: 'n=4&deep=1', scheme: 'light' as const, act: 'drag' },
  {
    name: 'tree-1280-dark-collapsed',
    width: 1280,
    query: 'n=7&deep=1&mode=dark',
    scheme: 'dark' as const,
    act: 'none',
  },
];
describe('first tree pictures', () => {
  it(
    'takes them',
    () =>
      scene.open({ width: 1280, scheme: 'light' }, async (page, run) => {
        for (const c of CASES) {
          await page.setViewportSize({ width: c.width, height: 900 });
          await page.emulateMedia({ colorScheme: c.scheme });
          await run.goto(`/?${c.query}`);
          await page.waitForSelector('[data-pack-canvas], [data-pack-graph]', { timeout: 20000 });
          await page.evaluate(() => document.fonts.ready);
          await page.waitForTimeout(500);
          if (c.act === 'two' || c.act === 'one') {
            const folds = page.locator('[data-pack-fold]', { hasText: '+' });
            const n = await folds.count();
            console.log('FOLDS', n);
            for (let i = 0; i < Math.min(c.act === 'one' ? 1 : 2, n); i += 1) {
              await folds.nth(i).click();
              await page.waitForTimeout(400);
            }
          }
          if (c.act === 'drag') {
            const box = await page.locator('[data-pack-canvas]').boundingBox();
            if (box !== null) {
              await page.mouse.move(box.x + 400, box.y + 200);
              await page.mouse.down();
              await page.mouse.move(box.x + 250, box.y + 120, { steps: 8 });
              await page.mouse.up();
              await page.waitForTimeout(300);
            }
          }
          await run.shot(page, c.name, { fullPage: true });
        }
        expect(run.errors).toEqual([]);
      }),
    120_000,
  );
});
