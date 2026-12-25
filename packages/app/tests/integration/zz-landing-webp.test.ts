/**
 * SCRATCH (throwaway, never for the product): the landing pictures as the site will serve them. Every PNG in
 * FY_LANDING_SHOTS_DIR becomes a .webp beside it, drawn by the test browser's own canvas: a phone picture keeps its exact
 * pixels (660x1428), a desktop picture (2560x1600) is scaled down to 2000x1250. Quality starts at 82 and steps down until the
 * file is under 160 KB; `webp-sizes.json` beside the pictures says what each came to.
 */
import { describe, it, setDefaultTimeout } from 'bun:test';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(300_000);

const dir = process.env.FY_LANDING_SHOTS_DIR ?? '';
const START_QUALITY = 82;
const LOWEST_QUALITY = 50;
const LIMIT_BYTES = 160_000;

/** In the page: one picture scaled to `fit` (or kept at its own size) and encoded as WebP. */
const encode = async (arg: { png: string; fit: { width: number; height: number } | null; quality: number }): Promise<{ bytes: number; b64: string; width: number; height: number } | null> => {
  const image = new Image();
  image.src = `data:image/png;base64,${arg.png}`;
  await image.decode();
  const width = arg.fit?.width ?? image.naturalWidth;
  const height = arg.fit?.height ?? image.naturalHeight;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (context === null) return null;
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, width, height);
  const blob = await new Promise<Blob | null>(done => canvas.toBlob(done, 'image/webp', arg.quality));
  if (blob === null) return null;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  // In chunks: one string per 32 KiB keeps the concatenation cheap on a large file.
  for (let at = 0; at < bytes.length; at += 32_768) binary += String.fromCharCode(...bytes.subarray(at, at + 32_768));
  return { bytes: bytes.length, b64: btoa(binary), width, height };
};

describe('landing pictures as webp', () => {
  it('converts every picture', async () => {
    if (dir === '') throw new Error('FY_LANDING_SHOTS_DIR is not set');
    const names = (await readdir(dir)).filter(name => name.endsWith('.png') && /-(desktop|phone)-(light|dark)\.png$/u.test(name)).sort();
    if (names.length === 0) throw new Error(`no landing picture (PNG) in ${dir}`);
    const browser = await sharedChromium();
    const context = await browser.newContext();
    const sizes: Record<string, { bytes: number; quality: number; width: number; height: number; source: string }> = {};
    try {
      const tab = await context.newPage();
      for (const name of names) {
        const stem = name.slice(0, -4);
        const desktop = stem.includes('-desktop-');
        const png = Buffer.from(await readFile(join(dir, name))).toString('base64');
        let quality = START_QUALITY;
        for (;;) {
          const made = await tab.evaluate(encode, { png, fit: desktop ? { width: 2000, height: 1250 } : null, quality });
          if (made === null) throw new Error(`${name}: the browser made no webp`);
          await writeFile(join(dir, `${stem}.webp`), Buffer.from(made.b64, 'base64'));
          sizes[stem] = { bytes: made.bytes, quality, width: made.width, height: made.height, source: name };
          if (made.bytes < LIMIT_BYTES || quality <= LOWEST_QUALITY) break;
          quality -= 4;
        }
        const row = sizes[stem] as (typeof sizes)[string];
        console.log(`WEBP ${stem}: ${String(row.bytes)} bytes, quality ${String(row.quality)}, ${String(row.width)}x${String(row.height)}${row.bytes < LIMIT_BYTES ? '' : '  OVER 160 KB'}`);
      }
    } finally {
      await context.close();
    }
    await writeFile(join(dir, 'webp-sizes.json'), JSON.stringify(sizes, null, 2));
    const over = Object.entries(sizes).filter(([, row]) => row.bytes >= LIMIT_BYTES).map(([stem]) => stem);
    console.log(`WEBP TOTAL ${String(Object.keys(sizes).length)} files; over 160 KB: ${over.length === 0 ? 'none' : over.join(', ')}`);
  });
});
