/** THROWAWAY (website pictures): segment 6, round 2: Settings > Files (the real file list), as in round 1 under its round-2 name. 390 light + dark. */
import { describe, it } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
const scene = visualScene({ entry: 'fixtures/zz-site-r2-s6-files-scene.tsx', from: import.meta.dir });
type Box = { x: number; y: number; width: number; height: number };
/** From the top of the page (its own 16 px gutter kept) to the end of the nth group of files. */
const groupCut = (page: import('playwright-core').Page, nth: number): Promise<Box> =>
  page.evaluate(at => {
    const groups = document.querySelectorAll('[data-config-group]');
    const end = (groups[Math.min(at, groups.length - 1)] as HTMLElement).getBoundingClientRect();
    return { x: 0, y: 0, width: document.documentElement.clientWidth, height: Math.ceil(end.bottom + 16) };
  }, nth);

async function save(page: import('playwright-core').Page, name: string, box: Box, errors: readonly string[]): Promise<void> {
  const png = await page.screenshot({ clip: box });
  const conv = await page.context().newPage();
  const b64 = await conv.evaluate(async (data: string) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + data;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    c.getContext('2d')!.drawImage(img, 0, 0);
    return c.toDataURL('image/webp', 0.92).split(',')[1] as string;
  }, png.toString('base64'));
  await conv.close();
  const webp = Buffer.from(b64, 'base64');
  await writeFile(join(OUT, `${name}.png`), png);
  await writeFile(join(OUT, `${name}.webp`), webp);
  console.log(`SHOT ${name} css ${String(box.width)}x${String(box.height)} webp ${String(webp.length)} errors ${JSON.stringify(errors)}`);
}

describe('settings files, round 2', () => {
  for (const scheme of ['light', 'dark'] as const)
    it(`list 390 ${scheme}`, async () => {
      await mkdir(OUT, { recursive: true });
      await scene.open({ width: 390, height: 1_800, scheme }, async (page, run) => {
        await run.goto(`/?theme=studio-${scheme}&view=list`);
        await page.waitForSelector('[data-config-files-panel] [data-config-group]');
        await settled(page);
        await page.waitForTimeout(700);
        await save(page, `s6-feat2-files-r2-390-${scheme}`, await groupCut(page, 1), run.errors);
        if (run.errors.length > 0) throw new Error(run.errors.join('\n'));
      });
    }, 120_000);
});
