import { describe, it } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { settled, sharedChromium, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/make-scene.tsx', from: import.meta.dir, shots: 'MKPICS' });
const CELLS = [
  { width: 390, height: 844, scheme: 'light' as const },
  { width: 390, height: 844, scheme: 'dark' as const },
  { width: 1280, height: 720, scheme: 'light' as const },
  { width: 1280, height: 720, scheme: 'dark' as const },
];
const SHOTS = ['one', 'several', 'none', 'cannot', 'failed'];
describe('Make page pictures (throwaway)', () => {
  for (const cell of CELLS)
    for (const view of SHOTS)
      it(`${view} ${cell.width}-${cell.scheme}`, () =>
        scene.open(cell, async (page, run) => {
          await run.goto(`/?theme=watercolour-${cell.scheme}&view=${view}`);
          await page.waitForSelector('[data-create-step="make"]', { timeout: 15_000 });
          await page.waitForTimeout(900);
          await settled(page);
          await run.shot(page, `${view}-${cell.width}-${cell.scheme}`, { fullPage: false });
        }));
  for (const cell of CELLS)
    it(`sheet ${cell.width}-${cell.scheme}`, async () => {
      const dir = process.env.FY_MKPICS_SHOTS_DIR ?? '';
      const imgs: string[] = [];
      for (const view of SHOTS) {
        const png = await readFile(join(dir, `${view}-${cell.width}-${cell.scheme}.png`));
        imgs.push(`<figure style="margin:0"><figcaption style="font:12px sans-serif;color:#888">${view}</figcaption><img style="width:${cell.width}px;border:1px solid #888" src="data:image/png;base64,${png.toString('base64')}"></figure>`);
      }
      const browser = await sharedChromium();
      const ctx = await browser.newContext({ viewport: { width: cell.width === 390 ? 2100 : 2700, height: 900 } });
      const page = await ctx.newPage();
      await page.setContent(`<body style="margin:8px;background:#222;display:flex;flex-wrap:wrap;gap:12px">${imgs.join('')}</body>`);
      await page.waitForTimeout(500);
      const jpg = await page.screenshot({ type: 'jpeg', quality: 85, fullPage: true });
      await writeFile(join(dir, `make-${cell.width}-${cell.scheme}.jpg`), jpg);
      await ctx.close();
    });
});
