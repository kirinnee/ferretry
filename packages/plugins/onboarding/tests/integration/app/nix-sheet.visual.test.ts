/** Throwaway: builds the two sheets (a title over each picture) as JPEG from the PNGs in FY_SHEET_DIR. */
import { expect, it, setDefaultTimeout } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(240_000);
const dir = process.env.FY_SHEET_DIR ?? '';
const TITLES: Record<string, string> = {
  e1: 'E1  Express or Advanced?',
  e2: 'E2  Your computer’s password',
  e3: 'E3  What do you have?  (line at the foot)',
  e4: 'E4  Getting your first ferret',
  e5: 'E5  Nix did not work',
  e6: 'E6  No password, tmux missing',
  'c1-ticked': 'C1  Custom: ticked',
  'c1-unticked': 'C1  Custom: unticked',
  'c1-nix': 'C1  Custom: Nix is there',
  'c1-nochrome': 'C1  Custom: no Chrome for this system',
};
const SHEETS = [
  { name: '390', cols: 5, scale: 1.5, shots: ['light-e1', 'light-e2', 'light-e3', 'light-e4', 'light-e5', 'light-e6', 'light-c1-ticked', 'light-c1-unticked', 'light-c1-nix', 'light-c1-nochrome', 'dark-e2', 'dark-c1-ticked', 'dark-c1-unticked', 'dark-c1-nix'], width: 390 },
  { name: '1280', cols: 3, scale: 1, shots: ['light-e1', 'light-e2', 'light-e3', 'light-e4', 'light-e5', 'light-e6', 'light-c1-ticked', 'light-c1-unticked', 'light-c1-nix'], width: 1280 },
];
for (const sheet of SHEETS)
  it(`sheet ${sheet.name}`, async () => {
    const cells: string[] = [];
    for (const shot of sheet.shots) {
      const [mode, ...rest] = shot.split('-');
      const kase = rest.join('-');
      const data = (await readFile(`${dir}/${sheet.width}-${shot}.png`)).toString('base64');
      cells.push(`<figure><figcaption>${TITLES[kase]}${mode === 'dark' ? '  (dark)' : ''}</figcaption><img src="data:image/png;base64,${data}"></figure>`);
    }
    const html = `<!doctype html><meta charset="utf-8"><style>
      body{margin:0;padding:24px;background:#e9e7e2;font:600 ${sheet.width === 390 ? 20 : 28}px system-ui,sans-serif;color:#222}
      .g{display:grid;grid-template-columns:repeat(${sheet.cols},${sheet.width}px);gap:28px;align-items:start}
      figure{margin:0}figcaption{margin:0 0 8px}
      img{width:${sheet.width}px;display:block;border-radius:6px;box-shadow:0 1px 6px #0004}
    </style><div class="g">${cells.join('')}</div>`;
    const browser = await sharedChromium();
    const context = await browser.newContext({ viewport: { width: 2600, height: 900 }, deviceScaleFactor: sheet.scale });
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    const buffer = await page.screenshot({ type: 'jpeg', quality: 82, fullPage: true });
    await writeFile(`${dir}/sheet-${sheet.name}.jpg`, buffer);
    await context.close();
    expect(buffer.length).toBeGreaterThan(10_000);
  });
