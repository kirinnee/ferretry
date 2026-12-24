/** SCRATCH (not for merge): four sheets (390/1280 x light/dark), before beside now, webp. Env: FY_OFFLINE_BEFORE_DIR, FY_OFFLINE_NOW_DIR, FY_OFFLINE_SHEETS_DIR. */
import { describe, it, setDefaultTimeout } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(300_000);
const beforeDir = process.env.FY_OFFLINE_BEFORE_DIR ?? '';
const nowDir = process.env.FY_OFFLINE_NOW_DIR ?? '';
const sheets = process.env.FY_OFFLINE_SHEETS_DIR ?? '/tmp/sheets';
const ROWS = [
  { title: 'Voice mode', before: 'voice-mode-after8s', now: 'voice-mode' },
  { title: 'Voice mode: Look again now pressed', before: undefined, now: 'voice-mode-looking' },
  { title: 'Voice mode: 3 s later, still away', before: undefined, now: 'voice-mode-still' },
  { title: 'A machine page: Ferret limits', before: 'ferret-limits', now: 'ferret-limits' },
  { title: 'Layout (this browser only)', before: 'layout', now: 'layout' },
];
const exists = async (path: string): Promise<boolean> => (await Bun.file(path).exists());
const b64 = async (path: string): Promise<string> => (await readFile(path)).toString('base64');

describe('sheets', () => {
  for (const scheme of ['light', 'dark'])
    for (const width of [390, 1280])
      it(`${scheme} ${width}`, async () => {
        const items: { title: string; before: string | undefined; now: string | undefined }[] = [];
        for (const row of ROWS) {
          const before = row.before === undefined ? undefined : join(beforeDir, `before-${row.before}-${scheme}-${width}.png`);
          const now = join(nowDir, `now-${row.now}-${scheme}-${width}.png`);
          items.push({
            title: row.title,
            before: before !== undefined && (await exists(before)) ? await b64(before) : undefined,
            now: (await exists(now)) ? await b64(now) : undefined,
          });
        }
        const browser = await sharedChromium();
        const context = await browser.newContext();
        const page = await context.newPage();
        const scale = width === 390 ? 0.5 : 0.5;
        const data = await page.evaluate(
          async ({ items, scale, dark }) => {
            const load = (b64: string) => new Promise<HTMLImageElement>((resolve, reject) => {
              const image = new Image();
              image.onload = () => resolve(image);
              image.onerror = reject;
              image.src = `data:image/png;base64,${b64}`;
            });
            const loaded = await Promise.all(items.map(async item => ({ title: item.title, before: item.before ? await load(item.before) : undefined, now: item.now ? await load(item.now) : undefined })));
            const cellW = Math.round((loaded.find(l => l.now)?.now?.width ?? 780) * scale);
            const cellH = Math.round((loaded.find(l => l.now)?.now?.height ?? 800) * scale);
            const gap = 12, head = 30;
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
            return canvas.toDataURL('image/webp', 0.78).split(',')[1] as string;
          },
          { items, scale, dark: scheme === 'dark' },
        );
        await mkdir(sheets, { recursive: true });
        await writeFile(join(sheets, `sheet-${width}-${scheme}.webp`), Buffer.from(data, 'base64'));
        await context.close();
      });
});
