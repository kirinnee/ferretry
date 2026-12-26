/** THROWAWAY (website pictures): segment 5, ROUND 3, only the Commands card of the Insights page (Opus items A10 and B6): the rows are the same
 * ferret's hour as the Time page (10 min of tests over 12 runs with 1 failed, 3 min of builds over 4 runs, 2 min of git over 30 runs), and the
 * picture has 12 px of air above the title and under its last row. Light + dark, PNG and WebP, dpr 2. */
import { describe, it } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { settled, visualScene } from '@ferretry/app/testing/browser';
import { air } from './zz-site-r3-bands.ts';

const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
const scene = visualScene({ entry: 'fixtures/zz-site-s5-r3-scene.tsx', from: import.meta.dir });
type Box = { x: number; y: number; width: number; height: number };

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
  console.log(`AIR ${name} ${await air(page.context(), png)}`);
  console.log(`SHOT ${name} css ${String(box.width)}x${String(box.height)} webp ${String(webp.length)} errors ${JSON.stringify(errors)}`);
}
const open = async (page: Page, id: string): Promise<void> => {
  const toggle = page.locator(`[data-fold="${id}"] [data-fold-toggle]`).first();
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await settled(page);
  await page.waitForTimeout(500);
};
/** The table of the Commands fold goes on past git ("Everything else", "Billed input") and a note follows it. All of that is hidden for the shot
 * (the picture ends 12 px under the git row), and the fold's own hairlines are made clear, so no line sits inside the air. */
const trimCommands = async (page: Page): Promise<void> => {
  const hidden = await page.evaluate(() => {
    const fold = document.querySelector('[data-fold="commands"]') as HTMLElement;
    const more = document.querySelector('[data-command-more="git"]') as HTMLElement;
    const limit = more.getBoundingClientRect().bottom - 1;
    const names: string[] = [];
    for (const el of fold.querySelectorAll<HTMLElement>('*')) {
      const b = el.getBoundingClientRect();
      if (b.height > 0 && b.top >= limit && !more.contains(el)) {
        el.classList.add('fy-r3-hide');
        if (names.length < 10) names.push(`${el.tagName}.${el.className.toString().slice(0, 24)}`);
      }
    }
    for (const el of [fold, fold.previousElementSibling, fold.nextElementSibling] as (HTMLElement | null)[]) {
      if (el === null) continue;
      el.style.setProperty('border-top-color', 'transparent', 'important');
      el.style.setProperty('border-bottom-color', 'transparent', 'important');
    }
    const cs = getComputedStyle(fold);
    return {
      names,
      fold: [fold.getBoundingClientRect().top, fold.getBoundingClientRect().bottom].map(Math.round),
      foldBorder: `${cs.borderTopWidth} ${cs.borderTopColor} / ${cs.borderBottomWidth}`,
      prev: fold.previousElementSibling === null ? null : `${(fold.previousElementSibling as HTMLElement).tagName}.${(fold.previousElementSibling as HTMLElement).className.toString().slice(0, 50)}`,
    };
  });
  console.log(`HIDE ${JSON.stringify(hidden)}`);
  await page.addStyleTag({ content: '.fy-r3-hide { display: none !important; }' });
  await page.waitForTimeout(400);
};
/** 12 px above what the title shows (its words and its chevron) to 12 px under the git row's bar, as wide as the phone. */
const commandsCut = (page: Page): Promise<Box> =>
  page.evaluate(() => {
    const round = (b: DOMRect): number[] => [b.left, b.top, b.right, b.bottom].map(Math.round);
    const toggle = document.querySelector('[data-fold="commands"] [data-fold-toggle]') as HTMLElement;
    const shown: number[] = [];
    const walker = document.createTreeWalker(toggle, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if ((node.textContent ?? '').trim() === '') continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const b of range.getClientRects()) shown.push(b.top);
    }
    for (const el of toggle.querySelectorAll<HTMLElement | SVGElement>('svg, img')) {
      const b = el.getBoundingClientRect();
      if (b.height > 0 && b.width > 0) shown.push(b.top);
    }
    const contentTop = Math.min(...shown);
    const more = (document.querySelector('[data-command-more="git"]') as HTMLElement).getBoundingClientRect();
    const fold = (document.querySelector('[data-fold="commands"]') as HTMLElement).getBoundingClientRect();
    const y = Math.max(0, Math.floor(contentTop - 12));
    const bottom = Math.ceil(more.bottom + 12);
    return {
      x: 0,
      y,
      width: document.documentElement.clientWidth,
      height: bottom - y,
      airTop: contentTop - y,
      airBottom: bottom - more.bottom,
      toggle: round(toggle.getBoundingClientRect()),
      more: round(more),
      fold: round(fold),
    };
  });

describe('segment 5 pictures (round 3)', () => {
  for (const scheme of ['light', 'dark'] as const)
    it(`commands 390 ${scheme}`, () =>
      scene.open({ width: 390, height: 3_000, scheme }, async (page, run) => {
        await mkdir(OUT, { recursive: true });
        const tag = `390-${scheme}`;
        await run.goto(`/?page=insights&theme=studio-${scheme}`);
        await page.waitForSelector('[data-analytics-overview] [data-fold-controls]');
        await settled(page);
        await open(page, 'commands');
        await page.waitForTimeout(600);
        console.log(`TEXT commands ${tag} ${JSON.stringify(await page.locator('[data-fold="commands"]').innerText())}`);
        await trimCommands(page);
        const box = await commandsCut(page);
        console.log(`CUT commands ${tag} ${JSON.stringify(box)}`);
        await save(page, `s5-feat3-commands-r3-${tag}`, { x: box.x, y: box.y, width: box.width, height: box.height }, run.errors);
        if (run.errors.length > 0) throw new Error(run.errors.join('\n'));
      }, { context: { deviceScaleFactor: 2 } }), 180_000);
});
