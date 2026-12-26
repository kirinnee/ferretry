/** THROWAWAY (website pictures): segment 5, ROUND 2. The Time page (main 390 with the timeline head, main 760 with the open timeline) and the Insights
 * figures that add up; light + dark, PNG and WebP. The laptop picture is taken at dpr 2 (the helper's own default for a non-phone cell is 1). */
import { describe, it } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
const scene = visualScene({ entry: 'fixtures/zz-site-s5-scene.tsx', from: import.meta.dir });
type Box = { x: number; y: number; width: number; height: number };

type Cut = { readonly nth?: number; readonly below?: number; readonly above?: number; readonly side?: number; readonly skipLine?: boolean };
/** From the top of the first `start` to the bottom of the `nth`-th `end`, with the page's own gutter (16 px) and air around it.
 * `skipLine`: the picture begins INSIDE the fold, under its own hairline border, with no air above. */
const between = (page: Page, start: string, end: string, cut: Cut = {}): Promise<Box> =>
  page.evaluate(
    ([a, b, nth, below, above, side, skipLine]) => {
      const A = (document.querySelectorAll(a)[0] as HTMLElement).getBoundingClientRect();
      const all = document.querySelectorAll(b);
      const E = (all[Math.min(nth, all.length - 1)] as HTMLElement).getBoundingClientRect();
      const x = Math.max(0, Math.floor(A.left - side));
      const y = skipLine ? Math.ceil(A.top + 2) : Math.max(0, Math.floor(A.top - above));
      const right = Math.min(document.documentElement.clientWidth, Math.ceil(Math.max(A.right, E.right) + side));
      return { x, y, width: right - x, height: Math.ceil(E.bottom + below) - y };
    },
    [start, end, cut.nth ?? 0, cut.below ?? 12, cut.above ?? 12, cut.side ?? 16, cut.skipLine === true] as const,
  );
const element = (page: Page, selector: string): Promise<Box> => between(page, selector, selector);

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
const open = async (page: Page, id: string): Promise<void> => {
  const toggle = page.locator(`[data-fold="${id}"] [data-fold-toggle]`).first();
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await settled(page);
  await page.waitForTimeout(500);
};
const inOrder = async (page: Page): Promise<void> => {
  await open(page, 'timeline');
  await page.locator('[data-fold="timeline"]').getByRole('radio', { name: 'In order' }).click();
  await settled(page);
  // the filter starts with idle time and "nothing recorded" ticked off; a person ticks "Show everything" so nothing says "left out"
  const button = page.locator('[data-flame-filter-button]');
  await button.click();
  const reset = page.locator('[data-flame-reset]');
  if ((await reset.count()) > 0) await reset.click();
  if ((await button.getAttribute('aria-expanded')) === 'true') await button.click();
  await settled(page);
  await page.waitForTimeout(900);
};
/** The phone main: the sentence, "Where it went", the head of the open timeline and its first four turns (the cut is the line under Turn 4). */
const phoneMain = (page: Page): Promise<Box> =>
  page.evaluate(() => {
    const say = (document.querySelector('[data-time-say]') as HTMLElement).getBoundingClientRect();
    const turns = document.querySelectorAll('g.fy-fl-frame[data-turn] > rect.fy-fl-rect');
    const r = (turns[Math.min(3, turns.length - 1)] as SVGRectElement).getBoundingClientRect();
    // 3 px of air: the two tab groups end 11 px above the sentence, so none of them is in the picture
    const y = Math.max(0, Math.floor(say.top - 3));
    return { x: 0, y, width: document.documentElement.clientWidth, height: Math.ceil(r.bottom - 1) - y };
  });
/** The fold's head down to the last turn row that fits a feature picture: the cut is the line under a whole turn. */
const turnCut = (page: Page, nth: number): Promise<Box> =>
  page.evaluate(at => {
    const fold = (document.querySelector('[data-fold="timeline"]') as HTMLElement).getBoundingClientRect();
    const turns = document.querySelectorAll('g.fy-fl-frame[data-turn] > rect.fy-fl-rect');
    const r = (turns[Math.min(at, turns.length - 1)] as SVGRectElement).getBoundingClientRect();
    // the fold itself, under its own hairline: no air above, so the picture begins at the word "Timeline"
    const y = Math.ceil(fold.top + 2);
    return { x: 0, y, width: document.documentElement.clientWidth, height: Math.ceil(r.bottom - 1) - y };
  }, nth);

const boxes = (page: Page, selector: string): Promise<unknown> =>
  page.evaluate(s => [...document.querySelectorAll<HTMLElement>(s)].map(el => ({ what: `${el.tagName} ${el.getAttribute('data-fold') ?? el.getAttribute('aria-label') ?? el.getAttribute('data-analytics-figure') ?? el.className.slice(0, 40)}`, l: Math.round(el.getBoundingClientRect().left), t: Math.round(el.getBoundingClientRect().top), r: Math.round(el.getBoundingClientRect().right), h: Math.round(el.getBoundingClientRect().height) })), selector);
const sideways = (page: Page): Promise<number> => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

describe('segment 5 pictures (round 2)', () => {
  for (const scheme of ['light', 'dark'] as const)
    for (const width of [390, 760] as const)
      it(`time ${String(width)} ${scheme}`, () =>
        scene.open({ width, height: 3_000, scheme }, async (page, run) => {
          await mkdir(OUT, { recursive: true });
          const tag = `${String(width)}-${scheme}`;
          await run.goto(`/?page=time&theme=studio-${scheme}`);
          await page.waitForSelector('[data-time-panel] [data-fold-controls]');
          await settled(page);
          await open(page, 'where');
          await inOrder(page);
          console.log(`TEXT where ${tag} ${JSON.stringify(await page.locator('[data-time-panel]').innerText())}`);
          console.log(`BOXES ${tag} sideways ${String(await sideways(page))} ${JSON.stringify(await boxes(page, '[data-time-say], .tm-sub, [data-fold-controls], [data-fold], [data-flame-marks]'))}`);
          if (width === 760) {
            // the laptop main: the sentence, where the time went, and the open timeline ("In order"), nothing above the sentence
            await save(page, `s5-main-r2-760-${scheme}`, await between(page, '[data-time-say]', '[data-fold="timeline"]', { above: 3, side: 10 }), run.errors);
          } else {
            await save(page, `s5-main-r2-390-${scheme}`, await phoneMain(page), run.errors);
            await save(page, `s5-feat1c-flame-turns-r2-390-${scheme}`, await turnCut(page, 3), run.errors);
          }
          if (run.errors.length > 0) throw new Error(run.errors.join('\n'));
        }, { context: { deviceScaleFactor: 2 } }), 180_000);

  for (const scheme of ['light', 'dark'] as const)
    it(`insights 390 ${scheme}`, () =>
      scene.open({ width: 390, height: 3_000, scheme }, async (page, run) => {
        await mkdir(OUT, { recursive: true });
        const tag = `390-${scheme}`;
        await run.goto(`/?page=insights&theme=studio-${scheme}`);
        await page.waitForSelector('[data-analytics-overview] [data-fold-controls]');
        await settled(page);
        await page.waitForTimeout(800);
        console.log(`BOXES ins ${tag} sideways ${String(await sideways(page))} ${JSON.stringify(await boxes(page, 'section[aria-label="Summary"], [data-analytics-figure], [data-fold="split-model"], [data-fold="split-runtime"], [data-fold="over-time"]'))}`);
        await open(page, 'split-model');
        await open(page, 'split-runtime');
        console.log(`TEXT splits ${tag} ${JSON.stringify(await page.locator('[data-fold="split-model"]').innerText())} ${JSON.stringify(await page.locator('[data-fold="split-runtime"]').innerText())} ${JSON.stringify(await page.locator('section[aria-label="Summary"]').innerText())}`);
        await save(page, `s5-feat2-figures-r2-${tag}`, await element(page, 'section[aria-label="Summary"]'), run.errors);
        // no air above "By model": the hairline over the fold is left out, the picture begins at the fold itself
        await save(page, `s5-feat2b-splits-cost-r2-${tag}`, await between(page, '[data-fold="split-model"]', '[data-fold="split-runtime"]', { skipLine: true }), run.errors);
        try {
          await page.locator('[data-analytics-measure]').getByText('Tokens', { exact: true }).first().click();
          await settled(page);
          await page.waitForTimeout(600);
          await save(page, `s5-feat2c-splits-tokens-r2-${tag}`, await between(page, '[data-fold="split-model"]', '[data-fold="split-runtime"]', { skipLine: true }), run.errors);
          await page.locator('[data-analytics-measure]').getByText('Cost', { exact: true }).first().click();
          await settled(page);
        } catch (error) {
          console.log(`MEASURE SWITCH ${String(error)}`);
        }
        await open(page, 'over-time');
        await save(page, `s5-feat2d-overtime-r2-${tag}`, await between(page, '[data-fold="over-time"]', '[data-fold="over-time"]', { skipLine: true }), run.errors);
        if (run.errors.length > 0) throw new Error(run.errors.join('\n'));
      }, { context: { deviceScaleFactor: 2 } }), 180_000);
});
