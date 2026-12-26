/** THROWAWAY (website pictures): segment 6, round 2: Settings > Plugins (the real switch list), cut at a whole row; the intro's second line is clipped by scene CSS. 390 light + dark, PNG and WebP. */
import { describe, it } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
const scene = visualScene({ entry: 'fixtures/zz-site-r2-s6-plugins-scene.tsx', from: import.meta.dir });
type Box = { x: number; y: number; width: number; height: number };

/** Scene CSS: the intro keeps its first line only ("A change starts after a restart." is clipped away). Nothing else is touched. */
const FIRST_LINE_ONLY = async (page: Page): Promise<void> => {
  const r = await page.evaluate(() => {
    const p = document.querySelector('[data-plugins] > p') as HTMLElement | null;
    if (p === null) return null;
    const style = getComputedStyle(p);
    const parsed = Number.parseFloat(style.lineHeight);
    return { line: Number.isNaN(parsed) ? `${String(Number.parseFloat(style.fontSize) * 1.5)}px` : style.lineHeight, text: p.textContent ?? '' };
  });
  if (r === null) throw new Error('no intro line');
  await page.addStyleTag({ content: `[data-plugins] > p{height:${r.line} !important;overflow:hidden !important}` });
  const after = await page.evaluate(() => {
    const p = document.querySelector('[data-plugins] > p') as HTMLElement;
    return `client ${String(p.clientHeight)} scroll ${String(p.scrollHeight)}`;
  });
  console.log(`INTRO line ${r.line} ${after} text ${JSON.stringify(r.text)}`);
};

/** From the top of the page (its own 16 px gutter kept) to the end of the nth row: the hairline under it is the last thing in the picture. */
const throughRow = (page: Page, nth: number): Promise<Box> =>
  page.evaluate(at => {
    const wrap = (document.querySelector('[data-scene-ready]') as HTMLElement).getBoundingClientRect();
    const rows = [...document.querySelectorAll('[data-plugins] [data-setting-row]')].map(el => el.getBoundingClientRect());
    const mine = rows[at] as DOMRect;
    const next = rows[at + 1] as DOMRect | undefined;
    const bottom = next === undefined ? wrap.bottom : Math.max(mine.bottom, next.top) + 1;
    return { x: Math.floor(wrap.left), y: Math.floor(wrap.top), width: Math.ceil(wrap.width), height: Math.ceil(bottom - wrap.top) };
  }, nth);

async function save(page: Page, name: string, box: Box, errors: readonly string[]): Promise<void> {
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

describe('plugins list, round 2', () => {
  for (const scheme of ['light', 'dark'] as const)
    it(`390 ${scheme}`, async () => {
      await mkdir(OUT, { recursive: true });
      await scene.open({ width: 390, height: 1_400, scheme }, async (page, run) => {
        await run.goto(`/?theme=studio-${scheme}&view=list`);
        await page.waitForSelector('[data-plugins] [data-plugin-control]');
        await settled(page);
        await page.waitForTimeout(600);
        await FIRST_LINE_ONLY(page);
        await page.waitForTimeout(200);
        console.log(`TEXT plugins ${scheme} ${JSON.stringify(await page.locator('[data-plugins]').innerText())}`);
        await save(page, `s6-feat1-plugins-r2-390-${scheme}`, await throughRow(page, 5), run.errors);
        if (run.errors.length > 0) throw new Error(run.errors.join('\n'));
      });
    }, 120_000);
});
