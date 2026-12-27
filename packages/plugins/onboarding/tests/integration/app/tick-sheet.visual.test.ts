import { expect, it, setDefaultTimeout } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { sharedChromium } from '@ferretry/app/testing/browser';
setDefaultTimeout(240_000);
const dir = process.env.FY_SHEET_DIR ?? '';
it('sheet', async () => {
  const cells: string[] = [];
  for (const [name, title] of [['light-0', 'Now (light)'], ['light-1', 'Proposal (light)'], ['dark-0', 'Now (dark)'], ['dark-1', 'Proposal (dark)']]) {
    const data = (await readFile(`${dir}/tick-${name}.png`)).toString('base64');
    cells.push(`<figure><figcaption>${title}</figcaption><img src="data:image/png;base64,${data}"></figure>`);
  }
  const html = `<!doctype html><meta charset="utf-8"><style>body{margin:0;padding:20px;background:#e9e7e2;font:600 20px system-ui}.g{display:grid;grid-template-columns:repeat(4,390px);gap:24px}figure{margin:0}figcaption{margin:0 0 8px}img{width:390px;border-radius:6px;box-shadow:0 1px 6px #0004}</style><div class="g">${cells.join('')}</div>`;
  const browser = await sharedChromium();
  const context = await browser.newContext({ viewport: { width: 1200, height: 600 }, deviceScaleFactor: 1.5 });
  const page = await context.newPage();
  await page.setContent(html, { waitUntil: 'load' });
  const buffer = await page.screenshot({ type: 'jpeg', quality: 85, fullPage: true });
  await writeFile(`${dir}/tick-sheet.jpg`, buffer);
  await context.close();
  expect(buffer.length).toBeGreaterThan(5000);
});
