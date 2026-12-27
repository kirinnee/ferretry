/** THROWAWAY: contact sheets of the walk pictures: one per page, 390 light, 390 dark, 1280 light, 1280 dark side by side. */
import { it, setDefaultTimeout } from 'bun:test';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(300_000);
const IN = process.env.WALK_IN ?? '';
const OUT = process.env.WALK_OUT ?? '';
it('sheets', async () => {
  const names = [...new Set(readdirSync(IN).filter(f => f.endsWith('.png')).map(f => f.replace(/-(390|1280)-(light|dark)\.png$/u, '')))];
  const browser = await sharedChromium();
  const context = await browser.newContext({ viewport: { width: 1900, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  for (const name of names) {
    const cell = (w: number, m: string, h: number): string => {
      const file = `${IN}/${name}-${w}-${m}.png`;
      let data = '';
      try { data = readFileSync(file).toString('base64'); } catch { return ''; }
      return `<img src="data:image/png;base64,${data}" style="height:${h}px;margin:0 6px;border:1px solid #888">`;
    };
    const html = `<body style="margin:0;background:#777;display:flex;align-items:flex-start;padding:6px">${cell(390, 'light', 760)}${cell(390, 'dark', 760)}${cell(1280, 'light', 380)}</body>`;
    await page.setContent(html);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${OUT}/w-${name}.jpg`, type: 'jpeg', quality: 72 });
    const html2 = `<body style="margin:0;background:#777;display:flex;align-items:flex-start;padding:6px">${cell(1280, 'dark', 380)}</body>`;
    await page.setContent(html2);
    await page.waitForTimeout(200);
  }
  await context.close();
});
