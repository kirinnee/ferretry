/** Throwaway: builds the two sheets (a title over each picture) as JPEG from the PNGs in FY_SHEET_DIR. */
import { expect, it, setDefaultTimeout } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(240_000);
const dir = process.env.FY_SHEET_DIR ?? '';
const TITLES: Record<string, string> = {
  all: 'EVERY agent offered (9), one failed with a long reason',
  three: 'Three: one ready, one 84 of 169 MB, one waiting',
  seven: 'Seven agents',
  failed: 'One failed of three',
  ready: 'All ready (goes on by itself)',
  scroll: 'A page that really scrolls (the foot veils the page)',
};
const SHEETS = [
  {
    name: '1280',
    cols: 2,
    scale: 1,
    width: 1280,
    shots: ['light-all', 'light-three', 'light-seven', 'light-failed', 'light-ready', 'light-scroll'],
  },
  {
    name: '390',
    cols: 4,
    scale: 1,
    width: 390,
    shots: [
      'light-all',
      'light-three',
      'light-seven',
      'light-failed',
      'light-ready',
      'light-scroll',
      'dark-all',
      'dark-three',
      'dark-failed',
    ],
  },
];
for (const sheet of SHEETS)
  it(`sheet ${sheet.name}`, async () => {
    const cells: string[] = [];
    for (const shot of sheet.shots) {
      const [mode, kase] = shot.split('-') as [string, string];
      const data = (await readFile(`${dir}/${sheet.width}-${shot}.png`)).toString('base64');
      cells.push(
        `<figure><figcaption>${TITLES[kase]}${mode === 'dark' ? '  (dark)' : ''}</figcaption><img src="data:image/png;base64,${data}"></figure>`,
      );
    }
    const html = `<!doctype html><meta charset="utf-8"><style>
      body{margin:0;padding:24px;background:#e9e7e2;font:600 ${sheet.width === 390 ? 18 : 28}px system-ui,sans-serif;color:#222}
      .g{display:grid;grid-template-columns:repeat(${sheet.cols},${sheet.width}px);gap:28px;align-items:start}
      figure{margin:0}figcaption{margin:0 0 8px}
      img{width:${sheet.width}px;display:block;border-radius:6px;box-shadow:0 1px 6px #0004}
    </style><div class="g">${cells.join('')}</div>`;
    const browser = await sharedChromium();
    const context = await browser.newContext({
      viewport: { width: 2600, height: 900 },
      deviceScaleFactor: sheet.scale,
    });
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    const buffer = await page.screenshot({ type: 'jpeg', quality: 80, fullPage: true });
    await writeFile(`${dir}/sheet-${sheet.name}.jpg`, buffer);
    await context.close();
    expect(buffer.length).toBeGreaterThan(10_000);
  });
