/** THROWAWAY (website pictures): segment 5, ROUND 3 mains. The REAL Time page of one ferret, shot at 390 and at 430 css px (the laptop picture:
 * the page shows it at 500 to 560 px, so its text reads at 14 css px or more) at dpr 2, light + dark, PNG and WebP.
 * The sentence, "Where it went" and the WHOLE timeline. The page's own "Open all / Show or hide" row, the Filter button and the Search box are
 * hidden for the shot by scene CSS (after a person's own clicks: "In order", then "Show everything" in the filter), so nothing says "left out".
 * One made-up story: the whole run, 2:05 PM to 3:10 PM (the chart keeps one height whatever the number of turns, so a four-turn run is not shorter). */
import { describe, it } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
const scene = visualScene({ entry: 'fixtures/zz-site-r3-m3-s5-scene.tsx', from: import.meta.dir });
type Box = { x: number; y: number; width: number; height: number };
/** Air of the picture's own edge colour, added on a side where the page had less than 12 px to give (nothing foreign is drawn in). */
type Air = { top: number; right: number; bottom: number; left: number };

const HIDE = '[data-time-panel] [data-fold-controls], [data-flame] > .fy-fl-bar { display: none !important; }';

async function save(page: Page, name: string, box: Box, air: Air, errors: readonly string[]): Promise<void> {
  const png = await page.screenshot({ clip: box });
  const conv = await page.context().newPage();
  const b64 = await conv.evaluate(
    async ([data, add]) => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + data;
      await img.decode();
      const W = img.naturalWidth;
      const H = img.naturalHeight;
      const c = document.createElement('canvas');
      c.width = W + add.left + add.right;
      c.height = H + add.top + add.bottom;
      const g = c.getContext('2d')!;
      // the colour just inside an edge (24 px in, past a rounded corner), read from the PNG itself
      const edge = (x: number, y: number): string => {
        const one = document.createElement('canvas');
        one.width = 1;
        one.height = 1;
        const og = one.getContext('2d')!;
        og.drawImage(img, x, y, 1, 1, 0, 0, 1, 1);
        const p = og.getImageData(0, 0, 1, 1).data;
        return `rgb(${String(p[0])},${String(p[1])},${String(p[2])})`;
      };
      g.fillStyle = edge(24, H - 3);
      g.fillRect(0, 0, c.width, c.height);
      if (add.top > 0) {
        g.fillStyle = edge(24, 2);
        g.fillRect(0, 0, c.width, add.top);
      }
      if (add.left > 0) {
        g.fillStyle = edge(2, Math.floor(H / 2));
        g.fillRect(0, 0, add.left, c.height);
      }
      if (add.right > 0) {
        g.fillStyle = edge(W - 3, Math.floor(H / 2));
        g.fillRect(c.width - add.right, 0, add.right, c.height);
      }
      g.drawImage(img, add.left, add.top);
      return c.toDataURL('image/webp', 0.92).split(',')[1] as string;
    },
    [png.toString('base64'), { top: air.top * 2, right: air.right * 2, bottom: air.bottom * 2, left: air.left * 2 }] as const,
  );
  await conv.close();
  const webp = Buffer.from(b64, 'base64');
  await writeFile(join(OUT, `${name}.png`), png);
  await writeFile(join(OUT, `${name}.webp`), webp);
  console.log(
    `SHOT ${name} css ${String(box.width + air.left + air.right)}x${String(box.height + air.top + air.bottom)} webp ${String(webp.length)} air ${JSON.stringify(air)} errors ${JSON.stringify(errors)}`,
  );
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

/** The sentence down to the end of the whole timeline: its last turn and its colour legend, 12 px of air under the legend. Below the legend the real chart has a status line and a "Table" toggle; they are above the cut, never hidden. */
const mainPicture = (page: Page): Promise<{ box: Box; air: Air; facts: Record<string, unknown> }> =>
  page.evaluate(() => {
    const rect = (selector: string): DOMRect => {
      const el = document.querySelector(selector);
      if (el === null) throw new Error(`not on the page: ${selector}`);
      return (el as HTMLElement).getBoundingClientRect();
    };
    const say = rect('[data-time-say]');
    const fold = rect('[data-fold="timeline"]');
    const shown = (selector: string): DOMRect[] =>
      [...document.querySelectorAll<HTMLElement>(selector)].filter(el => el.getClientRects().length > 0).map(el => el.getBoundingClientRect());
    // the picture ends under the colour legend; only where the chart has none, under its status line
    const key = shown('[data-fold="timeline"] [data-flame-key]');
    const lasts = key.length > 0 ? key : shown('[data-fold="timeline"] [data-flame-readout]');
    const lastBottom = Math.max(fold.top, ...lasts.map(r => r.bottom));
    // the two tab groups end about 11 px above the sentence: 10 px of air, so none of them is in the picture
    const y = Math.max(0, Math.floor(say.top - 10));
    const want = Math.ceil(lastBottom + 12);
    // the status line under the legend must not show at the bottom edge: the picture stops 2 px above it and gets the rest of its 12 px as air of the page's own colour
    const nextTop = shown('[data-fold="timeline"] [data-flame-readout]')[0]?.top ?? Number.POSITIVE_INFINITY;
    const bottom = Math.min(want, Math.floor(fold.bottom), Math.floor(nextTop - 2));
    const labels = [...document.querySelectorAll('[data-flame] text.fy-fl-label')].map(t => t.textContent ?? '');
    const turns = [...document.querySelectorAll('g.fy-fl-frame[data-turn] > rect.fy-fl-rect')].map(r => {
      const b = (r as SVGRectElement).getBoundingClientRect();
      return `${String(Math.round(b.left))},${String(Math.round(b.top))} ${String(Math.round(b.width))}x${String(Math.round(b.height))}`;
    });
    const text = (selector: string): string => (document.querySelector(selector) as HTMLElement | null)?.innerText ?? '';
    const fontOf = (selector: string): string => {
      const el = document.querySelector(selector) as HTMLElement | null;
      return el === null ? 'none' : `${getComputedStyle(el).fontSize} ${getComputedStyle(el).fontFamily.slice(0, 22)}`;
    };
    return {
      box: { x: 0, y, width: document.documentElement.clientWidth, height: bottom - y },
      air: { top: 0, right: 0, bottom: Math.max(0, want - bottom), left: 0 },
      facts: {
        sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        sayTop: Math.round(say.top),
        foldTop: Math.round(fold.top),
        lastBottom: Math.round(lastBottom),
        foldBottom: Math.round(fold.bottom),
        cutLabels: labels.filter(l => l.endsWith('…')),
        labels,
        turns,
        say: text('[data-time-say]'),
        sub: text('[data-time-panel] .tm-sub'),
        where: text('[data-fold="where"]').slice(0, 420),
        timelineHead: text('[data-fold="timeline"] [data-fold-toggle]').slice(0, 160),
        axis: text('[data-flame-axis]'),
        levels: text('[data-flame-levels]'),
        key: text('[data-flame-key]'),
        readout: text('[data-flame-readout]'),
        fontSay: fontOf('[data-time-say]'),
        fontSub: fontOf('[data-time-panel] .tm-sub'),
        fontLabel: fontOf('[data-flame] text.fy-fl-label'),
        inter: document.fonts.check('14px Inter'),
      },
    };
  });

describe('segment 5 mains (round 3)', () => {
  for (const run of ['full'] as const)
    for (const scheme of ['light', 'dark'] as const)
      for (const width of [390, 430] as const)
        it(`time ${run} ${String(width)} ${scheme}`, () =>
          scene.open({ width, height: 3_000, scheme }, async (page, run2) => {
            await mkdir(OUT, { recursive: true });
            const tag = `${run}-${String(width)}-${scheme}`;
            await run2.goto(`/?page=time&theme=studio-${scheme}${run === 'four' ? '&run=four' : ''}`);
            await page.waitForSelector('[data-time-panel] [data-fold-controls]');
            await settled(page);
            await open(page, 'where');
            await inOrder(page);
            await page.addStyleTag({ content: HIDE });
            await page.evaluate(() => document.fonts.ready);
            await page.waitForTimeout(800);
            const { box, air, facts } = await mainPicture(page);
            console.log(`FACTS ${tag} ${JSON.stringify(facts)}`);
            await save(page, `s5-main-r3-${tag}`, box, air, run2.errors);
            if (run2.errors.length > 0) throw new Error(run2.errors.join('\n'));
          }, { context: { deviceScaleFactor: 2 } }), 180_000);
});
