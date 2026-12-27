import { describe, it } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { settled, sharedChromium, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/ex-scene.tsx', from: import.meta.dir, shots: 'GHPICS' });
const CELLS = [
  { width: 390, height: 844, scheme: 'light' as const, mode: 'light' as const },
  { width: 1280, height: 720, scheme: 'dark' as const, mode: 'dark' as const },
];
describe('Express end (throwaway)', () => {
  for (const cell of CELLS)
    it(`express-end ${cell.width}-${cell.scheme}`, () =>
      scene.open(cell, async (page, run) => {
        await run.goto(`/?theme=watercolour-${cell.scheme}`);
        await page.waitForSelector('[data-scene-ready]', { timeout: 15_000 });
        await page.waitForTimeout(700);
        await settled(page);
        await run.shot(page, `express-end-${cell.width}-${cell.scheme}`, { fullPage: false });
      }));
  for (const cell of CELLS)
    it(`jpg ${cell.width}`, async () => {
      const dir = process.env.FY_GHPICS_SHOTS_DIR ?? '';
      const png = await readFile(join(dir, `express-end-${cell.width}-${cell.scheme}.png`));
      const browser = await sharedChromium();
      const ctx = await browser.newContext({ viewport: { width: cell.width, height: cell.height } });
      const page = await ctx.newPage();
      await page.setContent(`<body style="margin:0"><img style="width:${cell.width}px;display:block" src="data:image/png;base64,${png.toString('base64')}"></body>`);
      await writeFile(join(dir, `express-end-${cell.width}-${cell.scheme}.jpg`), await page.screenshot({ type: 'jpeg', quality: 85 }));
      await ctx.close();
    });
});
