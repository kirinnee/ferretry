/** SCRATCH (not for merge): four sheets (390/1280 x light/dark), before beside now, webp. Env: FY_BACK_BEFORE_DIR, FY_BACK_NOW_DIR, FY_BACK_SHEETS_DIR. */
import { describe, it, setDefaultTimeout } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(300_000);
const beforeDir = process.env.FY_BACK_BEFORE_DIR ?? '';
const nowDir = process.env.FY_BACK_NOW_DIR ?? '';
const sheets = process.env.FY_BACK_SHEETS_DIR ?? '/tmp/sheets';
const ROWS = [
  { title: 'Ferret list, machine away 4.5 s, nothing saved', name: 'list-away', both: true },
  { title: 'Machine back, something typed: one line, one button', name: 'page-back-touched', both: true },
];
const exists = async (path: string): Promise<boolean> => Bun.file(path).exists();
const b64 = async (path: string): Promise<string> => (await readFile(path)).toString('base64');

describe('sheets', () => {
  for (const scheme of ['light', 'dark'])
    for (const width of [390, 1280])
      it(`${scheme} ${width}`, async () => {
        const items: { title: string; before: string | undefined; now: string | undefined }[] = [];
        for (const row of ROWS) {
          const before = join(beforeDir, `before-${row.name}-${scheme}-${width}.png`);
          const now = join(nowDir, `now-${row.name}-${scheme}-${width}.png`);
          items.push({
            title: row.title,
            before: row.both && (await exists(before)) ? await b64(before) : undefined,
            now: (await exists(now)) ? await b64(now) : undefined,
          });
        }
        const browser = await sharedChromium();
        const context = await browser.newContext();
        const page = await context.newPage();
        const data = await page.evaluate(
          async ({ items, dark }) => {
            const load = (value: string) =>
              new Promise<HTMLImageElement>((resolve, reject) => {
                const image = new Image();
                image.onload = () => resolve(image);
                image.onerror = reject;
                image.src = `data:image/png;base64,${value}`;
              });
            const loaded = await Promise.all(
              items.map(async item => ({
                title: item.title,
                before: item.before ? await load(item.before) : undefined,
                now: item.now ? await load(item.now) : undefined,
              })),
            );
            const first = loaded.find(row => row.now)?.now;
            const cellW = Math.round((first?.width ?? 780) * 0.5);
            const cellH = Math.round((first?.height ?? 800) * 0.5);
            const gap = 12;
            const head = 30;
            const canvas = document.createElement('canvas');
            canvas.width = cellW * 2 + gap * 3;
            canvas.height = head + loaded.length * (cellH + head + gap) + gap;
            const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
            ctx.fillStyle = dark ? '#111' : '#eee';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.fillStyle = dark ? '#ddd' : '#222';
            ctx.font = '600 18px sans-serif';
            ctx.fillText('BEFORE', gap, 22);
            ctx.fillText('NOW', cellW + gap * 2, 22);
            loaded.forEach((row, index) => {
              const top = head + index * (cellH + head + gap);
              ctx.font = '14px sans-serif';
              ctx.fillText(row.title, gap, top + 18);
              if (row.before) ctx.drawImage(row.before, gap, top + 24, cellW, cellH);
              if (row.now) ctx.drawImage(row.now, cellW + gap * 2, top + 24, cellW, cellH);
            });
            return canvas.toDataURL('image/webp', 0.7).split(',')[1] as string;
          },
          { items, dark: scheme === 'dark' },
        );
        await mkdir(sheets, { recursive: true });
        await writeFile(join(sheets, `sheet-${width}-${scheme}.webp`), Buffer.from(data, 'base64'));
        await context.close();
      });
});
