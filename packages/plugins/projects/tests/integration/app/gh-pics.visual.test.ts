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
            await page.locator('[data-github-accounts] label, [data-github-accounts] [role="radio"], [data-github-accounts] button').first().click({ timeout: 5000 });
            await settled(page);
          }
          await run.shot(page, `${shot.name}-${cell.width}-${cell.scheme}`, { fullPage: false });
        }));
});

import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sharedChromium } from '@ferretry/app/testing/browser';

describe('JPEG sheets (throwaway)', () => {
  for (const cell of CELLS)
    it(`sheet ${cell.width}-${cell.scheme}`, async () => {
      const dir = process.env.FY_GHPICS_SHOTS_DIR ?? '';
      const imgs: string[] = [];
      for (const shot of SHOTS) {
        const png = await readFile(join(dir, `${shot.name}-${cell.width}-${cell.scheme}.png`));
        imgs.push(`<figure style="margin:0"><figcaption style="font:12px sans-serif;color:#888">${shot.name}</figcaption><img style="width:${cell.width}px;border:1px solid #888" src="data:image/png;base64,${png.toString('base64')}"></figure>`);
      }
      const browser = await sharedChromium();
      const ctx = await browser.newContext({ viewport: { width: cell.width === 390 ? 1700 : 2700, height: 900 } });
      const page = await ctx.newPage();
      await page.setContent(`<body style="margin:8px;background:#222;display:flex;flex-wrap:wrap;gap:12px">${imgs.join('')}</body>`);
      await page.waitForTimeout(500);
      const jpg = await page.screenshot({ type: 'jpeg', quality: 85, fullPage: true });
      await writeFile(join(dir, `gh-${cell.width}-${cell.scheme}.jpg`), jpg);
      await ctx.close();
    });
});
