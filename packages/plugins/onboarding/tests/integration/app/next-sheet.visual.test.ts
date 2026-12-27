/** Throwaway: puts the shots of one size on one sheet (next-<width>.jpg) in the same folder. */
import { describe, expect, it } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sharedChromium } from '@ferretry/app/testing/browser';

const DIR = process.env.FY_NEXTPAGES_SHOTS_DIR ?? '';
const ORDER = ['github', 'github-picked', 'passkey', 'mcp-add', 'mcp-add-ticked', 'mcp-test', 'voice'];
for (const width of [1280, 390])
  describe(`sheet ${width}`, () => {
    it('sheet', async () => {
      const cells: string[] = [];
      for (const kase of ORDER) {
        const data = await readFile(join(DIR, `${width}-${kase}.png`)).catch(() => undefined);
        if (data === undefined) continue;
        cells.push(`<figure><figcaption>${kase}</figcaption><img src="data:image/png;base64,${data.toString('base64')}"></figure>`);
      }
      const cols = width === 1280 ? 2 : 4;
      const w = width === 1280 ? 760 : 300;
      const html = `<!doctype html><meta charset=utf-8><style>body{margin:0;padding:16px;background:#f3f3f3;font:14px sans-serif;display:grid;grid-template-columns:repeat(${cols},${w}px);gap:16px}figure{margin:0}figcaption{font-weight:600;margin-bottom:4px}img{width:${w}px;border:1px solid #bbb;display:block}</style>${cells.join('')}`;
      const browser = await sharedChromium();
      const page = await browser.newPage({ viewport: { width: cols * (w + 16) + 16, height: 800 } });
      await page.setContent(html);
      await page.waitForTimeout(500);
      const jpg = await page.screenshot({ type: 'jpeg', quality: 80, fullPage: true });
      await writeFile(join(DIR, `next-${width}.jpg`), jpg);
      await page.close();
      console.log('SHEET', width, cells.length, jpg.length);
      expect(cells.length).toBeGreaterThan(0);
    });
  });
