/** THROWAWAY (never merged): a MEASUREMENT only, no picture. My run 1 and run 2 PNGs of the Pack tree, pixel by pixel, decoded in Chrome. */
import { expect, it } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sharedChromium } from '@ferretry/app/testing/browser';

const A = process.env.F12T_A ?? '';
const B = process.env.F12T_B ?? '';
const NAMES = ['f12t-tree-canvas-390-light', 'f12t-tree-canvas-390-dark', 'f12t-tree-canvas-1280-light', 'f12t-tree-canvas-1280-dark'];

it('f12t: run 1 against run 2, pixel by pixel', async () => {
  expect(A).not.toBe('');
  expect(B).not.toBe('');
  const read = async (dir: string, name: string) => (await readFile(join(dir, `${name}.png`))).toString('base64');
  const a = await Promise.all(NAMES.map(n => read(A, n)));
  const b = await Promise.all(NAMES.map(n => read(B, n)));
  const browser = await sharedChromium();
  const ctx = await browser.newContext({ viewport: { width: 400, height: 300 } });
  const page = await ctx.newPage();
  try {
    const lines = await page.evaluate(async ([as, bs, names]) => {
      const load = async (b64: string) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        c.getContext('2d')?.drawImage(img, 0, 0);
        return { d: c.getContext('2d')?.getImageData(0, 0, c.width, c.height).data as Uint8ClampedArray, w: c.width, h: c.height };
      };
      const bin = (v: number): number => (v < 4 ? 0 : v < 8 ? 1 : v < 16 ? 2 : v < 32 ? 3 : v < 64 ? 4 : 5);
      const out: string[] = [];
      for (let i = 0; i < names.length; i += 1) {
        const p = await load(as[i] as string);
        const q = await load(bs[i] as string);
        const pb = [0, 0, 0, 0, 0, 0];
        const qb = [0, 0, 0, 0, 0, 0];
        let diff = 0;
        let big = 0;
        let x0 = 1e9;
        let y0 = 1e9;
        let x1 = -1;
        let y1 = -1;
        let sharpP = 0;
        let sharpQ = 0;
        for (let y = 0; y < p.h; y += 1)
          for (let x = 0; x < p.w; x += 1) {
            const k = (y * p.w + x) * 4;
            const r = p.d[k] ?? 0;
            const g = p.d[k + 1] ?? 0;
            const b = p.d[k + 2] ?? 0;
            const r2 = q.d[k] ?? 0;
            const g2 = q.d[k + 1] ?? 0;
            const b2 = q.d[k + 2] ?? 0;
            pb[bin(Math.max(r, g, b) - Math.min(r, g, b))] = (pb[bin(Math.max(r, g, b) - Math.min(r, g, b))] ?? 0) + 1;
            qb[bin(Math.max(r2, g2, b2) - Math.min(r2, g2, b2))] = (qb[bin(Math.max(r2, g2, b2) - Math.min(r2, g2, b2))] ?? 0) + 1;
            const d = Math.abs(r - r2) + Math.abs(g - g2) + Math.abs(b - b2);
            if (d > 0) diff += 1;
            if (d > 30) {
              big += 1;
              if (x < x0) x0 = x;
              if (y < y0) y0 = y;
              if (x > x1) x1 = x;
              if (y > y1) y1 = y;
            }
            if (x + 1 < p.w) {
              sharpP += Math.abs(r + g + b - ((p.d[k + 4] ?? 0) + (p.d[k + 5] ?? 0) + (p.d[k + 6] ?? 0)));
              sharpQ += Math.abs(r2 + g2 + b2 - ((q.d[k + 4] ?? 0) + (q.d[k + 5] ?? 0) + (q.d[k + 6] ?? 0)));
            }
          }
        out.push(`DIFF ${names[i]} png ${p.w}x${p.h}; pixels not the same: ${diff} (over 30: ${big})${big > 0 ? ` in box x ${x0}..${x1}, y ${y0}..${y1}` : ''}; colour spread of run1 [0-4,4-8,8-16,16-32,32-64,64+] ${pb.join(',')}; run2 ${qb.join(',')}; edge sum run1 ${sharpP}, run2 ${sharpQ}`);
      }
      return out;
    }, [a, b, NAMES] as const);
    for (const line of lines) console.log(line);
  } finally { await ctx.close(); }
}, 120_000);
