/** Throwaway pictures of the pages that end in Next. FY_NEXTPAGES_SHOTS_DIR keeps <width>-<case>.png. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/next-pages-scene.tsx', from: import.meta.dir, shots: 'NEXTPAGES' });
const CASES = ['github', 'github-picked', 'passkey', 'mcp-add', 'mcp-add-ticked', 'mcp-test'];
const CELLS = [
  { width: 1280, height: 720 },
  { width: 390, height: 844 },
];
for (const cell of CELLS)
  describe(`next pages ${cell.width}`, () => {
    for (const kase of CASES)
      it(kase, () =>
        scene.open({ width: cell.width, mode: 'light' as const }, async (page, run) => {
          await page.setViewportSize(cell);
          const base = kase.startsWith('github') ? 'github' : kase.startsWith('mcp-add') ? 'mcp-add' : kase;
          await run.goto(`/?theme=watercolour-light&case=${base}`);
          await page.waitForSelector('[data-step-page], [data-create-step]');
          await settled(page);
          if (kase === 'github-picked') await page.locator('[data-choice="acc_2"]').click();
          if (kase === 'mcp-add-ticked') await page.locator('[data-choice]').first().click();
          await settled(page);
          await run.shot(page, `${cell.width}-${kase}`, { fullPage: true });
          const over = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
          console.log('SCROLL', cell.width, kase, over);
          expect(true).toBe(true);
        }),
      );
  });
