/**
 * One CONTACT SHEET per lane, made on the server (PULL-RULE: one JPEG, long side 1600, every picture named by step and width).
 *   bun scripts/morning-walk/sheet.ts <out dir of a lane, e.g. /home/kirin/mw-out/final-A> [more dirs...]  ->  <first dir>/sheet.jpg
 * Per step and width only the LAST picture is used (no repeats). Pictures of the pairing step are left out.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const dirs = process.argv.slice(2);
if (dirs.length === 0) throw new Error('usage: sheet.ts <lane out dir> [more dirs]');
const SIDE = 1600;
const picks = new Map<string, { file: string; label: string }>();
for (const dir of dirs) {
  const pictures = join(dir, 'pictures');
  if (!existsSync(pictures)) continue;
  for (const name of readdirSync(pictures).sort()) {
    const m = /^\d+-[A-Za-z0-9]+-(\d+)-(.+)\.jpg$/u.exec(name);
    if (m === null || (m[2] ?? '').startsWith('pair-')) continue;
    // the last picture per step and width wins
    picks.set(`${m[1]}|${m[2]}`, { file: join(pictures, name), label: `${m[2]} @${m[1]}` });
  }
}
const items = [...picks.values()].map(p => ({
  ...p,
  src: `data:image/jpeg;base64,${readFileSync(p.file).toString('base64')}`,
}));
const executablePath =
  Bun.which('google-chrome') ?? Bun.which('chromium') ?? Bun.which('chromium-browser') ?? undefined;
if (executablePath === undefined) throw new Error('no Chrome on this server');
const browser = await chromium.launch({ executablePath, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: SIDE, height: SIDE } });
  await page.setContent(
    `<body style="margin:0;background:#fff;font:11px sans-serif"><div id="s" style="position:relative;width:${SIDE}px;height:${SIDE}px"></div>${items
      .map((i, n) => `<img id="i${n}" src="${i.src}" style="display:none">`)
      .join('')}</body>`,
  );
  await page.waitForFunction(() => Array.from(document.images).every(i => i.complete), undefined, { timeout: 60_000 });
  const labels = items.map(i => i.label);
  await page.evaluate(
    ([side, texts]) => {
      const imgs = Array.from(document.images);
      const COLS = 6;
      const ratio = imgs.map(i => i.naturalHeight / Math.max(1, i.naturalWidth));
      let width = 400;
      const labelH = 14;
      const fits = (w: number): boolean => {
        const heights = new Array<number>(COLS).fill(0);
        for (const r of ratio) {
          const c = heights.indexOf(Math.min(...heights));
          heights[c] = (heights[c] ?? 0) + r * w + labelH + 3;
        }
        return Math.max(...heights) <= side && COLS * (w + 4) <= side;
      };
      while (width > 40 && !fits(width)) width -= 4;
      const colH = new Array<number>(COLS).fill(0);
      const root = document.getElementById('s') as HTMLElement;
      imgs.forEach((img, n) => {
        const c = colH.indexOf(Math.min(...colH));
        const h = (ratio[n] ?? 1) * width;
        const box = document.createElement('div');
        box.style.cssText = `position:absolute;left:${c * (width + 4)}px;top:${colH[c] ?? 0}px;width:${width}px`;
        box.innerHTML = `<div style="height:${labelH}px;overflow:hidden;white-space:nowrap">${texts[n]}</div><img src="${img.src}" style="width:${width}px;height:${h}px;display:block;border:1px solid #999;box-sizing:border-box">`;
        root.appendChild(box);
        colH[c] = (colH[c] ?? 0) + h + labelH + 3;
      });
    },
    [SIDE, labels] as const,
  );
  const jpeg = await page.screenshot({ type: 'jpeg', quality: 80, clip: { x: 0, y: 0, width: SIDE, height: SIDE } });
  const out = join(dirs[0] as string, 'sheet.jpg');
  writeFileSync(out, jpeg);
  console.log(`sheet ${out}: ${String(items.length)} pictures, ${String(jpeg.length)} bytes`);
  for (const [n, i] of items.entries()) console.log(`${String(n + 1).padStart(2)} ${i.label}`);
} finally {
  await browser.close();
}
