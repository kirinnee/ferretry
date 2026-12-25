/**
 * CONTACT SHEETS per lane, made on the server (PULL-RULE 3 and 6, everlee): phones and wide pictures on SEPARATE sheets.
 *   bun scripts/morning-walk/sheet.ts <lane out dir, e.g. /home/kirin/mw-out/final-A> [more dirs...]
 * writes <first dir>/sheet-phones-<n>.jpg (four 390 pictures side by side, FULL size, 1560 wide),
 *        <first dir>/sheet-wide-<n>.jpg   (two 1280 pictures per row, each 800 wide, two rows per sheet),
 * and prints which picture stands where. Per step and width only the LAST picture is used. Pairing pictures are left out.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const dirs = process.argv.slice(2);
if (dirs.length === 0) throw new Error('usage: sheet.ts <lane out dir> [more dirs]');
const picks = new Map<string, { file: string; width: number; label: string }>();
for (const dir of dirs) {
  const pictures = join(dir, 'pictures');
  if (!existsSync(pictures)) continue;
  for (const name of readdirSync(pictures).sort()) {
    const m = /^\d+-[A-Za-z0-9]+-(\d+)-(.+)\.jpg$/u.exec(name);
    if (m === null || (m[2] ?? '').startsWith('pair-')) continue;
    picks.set(`${m[1]}|${m[2]}`, { file: join(pictures, name), width: Number(m[1]), label: `${m[2]} @${m[1]}` });
  }
}
const all = [...picks.values()].map(p => ({
  ...p,
  src: `data:image/jpeg;base64,${readFileSync(p.file).toString('base64')}`,
}));
const phones = all.filter(p => p.width === 390);
const wide = all.filter(p => p.width !== 390);
const executablePath =
  Bun.which('google-chrome') ?? Bun.which('chromium') ?? Bun.which('chromium-browser') ?? undefined;
if (executablePath === undefined) throw new Error('no Chrome on this server');
const browser = await chromium.launch({ executablePath, headless: true });
const LABEL = 16;
const render = async (
  name: string,
  items: typeof all,
  cell: { w: number; h: number },
  cols: number,
  rows: number,
): Promise<void> => {
  const W = cols * cell.w;
  const H = rows * (cell.h + LABEL);
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  const html = items
    .map((it, n) => {
      const x = (n % cols) * cell.w;
      const y = Math.floor(n / cols) * (cell.h + LABEL);
      return `<div style="position:absolute;left:${x}px;top:${y}px;width:${cell.w}px"><div style="height:${LABEL}px;font:12px sans-serif;white-space:nowrap;overflow:hidden">${it.label}</div><img src="${it.src}" style="width:${cell.w}px;height:${cell.h}px;display:block;object-fit:contain"></div>`;
    })
    .join('');
  await page.setContent(`<body style="margin:0;background:#fff">${html}</body>`);
  await page.waitForFunction(() => Array.from(document.images).every(i => i.complete), undefined, { timeout: 60_000 });
  const jpeg = await page.screenshot({ type: 'jpeg', quality: 82, clip: { x: 0, y: 0, width: W, height: H } });
  const out = join(dirs[0] as string, name);
  writeFileSync(out, jpeg);
  console.log(
    `${out}: ${String(W)}x${String(H)}, ${String(jpeg.length)} bytes: ${items.map(i => i.label).join(' | ')}`,
  );
  await page.close();
};
try {
  for (let i = 0; i < phones.length; i += 4) {
    await render(`sheet-phones-${String(i / 4 + 1)}.jpg`, phones.slice(i, i + 4), { w: 390, h: 844 }, 4, 1);
  }
  for (let i = 0; i < wide.length; i += 4) {
    await render(`sheet-wide-${String(i / 4 + 1)}.jpg`, wide.slice(i, i + 4), { w: 800, h: 563 }, 2, 2);
  }
  console.log(`${String(phones.length)} phone pictures, ${String(wide.length)} wide pictures`);
} finally {
  await browser.close();
}
