/** Throwaway: the two sheets of Express with the programs as JPEG, a title over each picture. */
import { expect, it, setDefaultTimeout } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(240_000);
const dir = process.env.FY_SHEET_DIR ?? '';
const TITLES: Record<string, string> = {
  e1: 'E1: the first question, with the line',
  e2: 'E2: the computer’s password',
  'e2-wrong': 'E2: a wrong password',
  foot: 'The question page, with the foot line',
  e4: 'E4: the working page, one row',
  e6: 'E6: one line for you',
  end: 'The end page, both notes',
};
const ORDER = (process.env.FY_SHEET_CASES ?? 'e1,e2,e2-wrong,foot,e4,e6,end').split(',');
for (const sheet of [
  { name: '390', width: 390, cols: 4, scale: 1.5 },
  { name: '1280', width: 1280, cols: 2, scale: 1 },
])
  it(`sheet ${sheet.name}`, async () => {
    const cells: string[] = [];
    for (const kase of ORDER) {
      const data = (await readFile(`${dir}/${sheet.width}-${kase}.png`)).toString('base64');
      cells.push(`<figure><figcaption>${TITLES[kase]}</figcaption><img src="data:image/png;base64,${data}"></figure>`);
    }
    const html = `<!doctype html><meta charset="utf-8"><style>
      body{margin:0;padding:24px;background:#e9e7e2;font:600 ${sheet.width === 390 ? 20 : 28}px system-ui,sans-serif;color:#222}
      .g{display:grid;grid-template-columns:repeat(${sheet.cols},${sheet.width}px);gap:28px;align-items:start}
      figure{margin:0}figcaption{margin:0 0 8px}
      img{width:${sheet.width}px;display:block;border-radius:6px;box-shadow:0 1px 6px #0004}
    </style><div class="g">${cells.join('')}</div>`;
    const browser = await sharedChromium();
    const context = await browser.newContext({ viewport: { width: 2800, height: 900 }, deviceScaleFactor: sheet.scale });
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    const buffer = await page.screenshot({ type: 'jpeg', quality: 82, fullPage: true });
    await writeFile(`${dir}/${process.env.FY_SHEET_PREFIX ?? 'express-tools'}-${sheet.name}.jpg`, buffer);
    await context.close();
    expect(buffer.length).toBeGreaterThan(10_000);
  });
