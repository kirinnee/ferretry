/** Throwaway: the two sheets of the calm tools page as JPEG, a title over each picture. */
import { expect, it, setDefaultTimeout } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(240_000);
const dir = process.env.FY_SHEET_DIR ?? '';
const TITLES: Record<string, string> = {
  'all-missing': 'All missing (Custom, with the Nix box)',
  'two-here': 'Two are there already',
  password: 'The password is asked',
  failed: 'One failed',
  'by-hand': 'tmux only by hand (no command)',
  'settings-two': 'Settings: two are there',
  'settings-all': 'Settings: all are there',
  'settings-password': 'Settings: the password view',
};
const SHEETS = [
  {
    name: '390',
    width: 390,
    cols: 5,
    scale: 1.5,
    shots: ['light-all-missing', 'light-two-here', 'light-password', 'light-failed', 'light-by-hand', 'light-settings-two', 'light-settings-password', 'dark-all-missing', 'dark-two-here', 'dark-password', 'dark-failed', 'dark-settings-two', 'dark-settings-password'],
  },
  {
    name: '1280',
    width: 1280,
    cols: 2,
    scale: 1,
    shots: ['light-all-missing', 'light-two-here', 'light-password', 'light-failed', 'light-by-hand', 'light-settings-two', 'light-settings-password', 'light-settings-all'],
  },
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
    const context = await browser.newContext({ viewport: { width: 2800, height: 900 }, deviceScaleFactor: sheet.scale });
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    const buffer = await page.screenshot({ type: 'jpeg', quality: 82, fullPage: true });
    await writeFile(`${dir}/sheet-${sheet.name}.jpg`, buffer);
    await context.close();
    expect(buffer.length).toBeGreaterThan(10_000);
  });
