/** shared helper pasted into each throwaway test: PNG + WebP of one element or clip. */
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BrowserContext, Locator, Page } from 'playwright-core';
export async function shoot(ctx: BrowserContext, target: Locator | Page, out: string, stem: string, clip?: { x: number; y: number; width: number; height: number }): Promise<void> {
  const png = clip === undefined ? await (target as Locator).screenshot({ path: join(out, `${stem}.png`) }) : await (target as Page).screenshot({ path: join(out, `${stem}.png`), clip, fullPage: true });
  const conv = await ctx.newPage();
  const b64 = await conv.evaluate(async (data: string) => { const img = new Image(); img.src = 'data:image/png;base64,' + data; await img.decode(); const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; c.getContext('2d')!.drawImage(img, 0, 0); return c.toDataURL('image/webp', 0.92).split(',')[1]; }, png.toString('base64'));
  await conv.close();
  await writeFile(join(out, `${stem}.webp`), Buffer.from(b64, 'base64'));
}
