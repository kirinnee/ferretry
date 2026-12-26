/** THROWAWAY (never merged): website segment 2 pictures of real app pieces, made-up data, 390/1280, light/dark, 2x, PNG + WebP. */
import { describe, expect, it } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const OUT = process.env.FY_SITE2_DIR ?? '/tmp/site2';
const scene = visualScene({ entry: 'fixtures/zz-s2-pack.tsx', from: import.meta.dir, shots: 'SITE2', context: { deviceScaleFactor: 2 } });
const PIECES: readonly { piece: string; name: string; wait: string; sel: string; tall?: boolean; from?: string; to?: string }[] = [{ piece: 'prompt', name: 'pack-model-prompt', wait: 'claude-opus-5-5', sel: '[data-shot="pack-model-prompt"]' }, { piece: 'choice', name: 'pack-model-choice', wait: 'Who picks the model', sel: '[data-pack-settings] > :nth-child(2)' }];

describe('site2 pack', () => {
  for (const p of PIECES)
    for (const width of [390, 1280] as const)
      for (const scheme of ['light', 'dark'] as const)
        it(`${p.name} ${width} ${scheme}`, () =>
          scene.open({ width, scheme, ...(p.tall === true ? { height: 4000 } : {}) }, async (page, run) => {
            await mkdir(OUT, { recursive: true });
            page.on('pageerror', e => console.log('PAGEERR', e.stack?.split('\n').slice(0, 6).join(' | ')));
            await run.goto(`/?piece=${p.piece}&theme=studio-${scheme}`);
            await page.waitForSelector(p.sel, { timeout: 30_000 });
            await page.getByText(p.wait, { exact: false }).first().waitFor({ timeout: 30_000 });
            await settled(page, { within: 20_000 });
            await page.waitForTimeout(1500);
            const target = page.locator(p.sel).first();
            const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
            const base = join(OUT, `${p.name}-${width}-${scheme}`);
            let png: Buffer;
            if (p.from !== undefined && p.to !== undefined) {
              const a = await page.getByText(p.from).first().boundingBox();
              const b = await page.getByText(p.to).first().boundingBox();
              if (a === null || b === null) throw new Error('crop marks not found');
              const y = Math.max(0, a.y - 14);
              const clip = { x: 0, y, width, height: b.y + b.height + 22 - y };
              console.log(`SHOT ${p.name}-${width}-${scheme} css ${clip.width}x${Math.round(clip.height)} sideways ${sideways} errors ${run.errors.length}`);
              png = await page.screenshot({ clip });
            } else {
              const box = await target.boundingBox();
              console.log(`SHOT ${p.name}-${width}-${scheme} css ${box?.width}x${Math.round(box?.height ?? 0)} sideways ${sideways} errors ${run.errors.length}`);
              png = await target.screenshot();
            }
            await writeFile(`${base}.png`, png);
            const conv = await page.context().newPage();
            const b64 = await conv.evaluate(async (data: string) => { const img = new Image(); img.src = 'data:image/png;base64,' + data; await img.decode(); const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; c.getContext('2d')!.drawImage(img, 0, 0); return c.toDataURL('image/webp', 0.92).split(',')[1]; }, png.toString('base64'));
            await writeFile(`${base}.webp`, Buffer.from(b64 as string, 'base64'));
            expect(run.errors).toEqual([]);
          }));
});
