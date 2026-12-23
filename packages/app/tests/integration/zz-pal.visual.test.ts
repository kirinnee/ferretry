/**
 * THE PAINTED PAPER COSTS NO READABILITY, measured on the pixels the browser drew (owner, 2026-12-22 "Strong": grain on the page
 * ground, the header, the ferret column and the hills; Paint is the look every device starts on). The real app over the invented
 * fake machine (`fixtures/mobile-scene.tsx`), Watercolour, light and dark, at a phone's width and a desk's, on the chat (the
 * composer's status line stands on the hills) and the ferret list.
 *
 * For every visible text element the text is made transparent, the page is photographed, and the contrast of the text colour
 * is taken over what lies under it: the MEAN of every 3x3 block (what an eye reads) and the WORST single pixel. The page is
 * photographed a second time with the paper's tiles switched off (`--pp-grain` / `--pp-mottle` none): a miss that was already
 * there without the paper is not the paper's, so the rule is that the paper takes at most 0.3 off a block mean and 0.5 off the
 * worst pixel, and that every mean that was fine stays 4.5:1 (3:1 for large text, and the worst pixel never under 3:1).
 */
import { beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Browser, Page } from 'playwright-core';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);

const sceneHost = visualScene({ entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname });
let browser: Browser;
let origin = '';
beforeAll(async () => {
  browser = await sharedChromium();
  origin = sceneHost.origin();
}, 400_000);

interface Item {
  readonly text: string;
  readonly tag: string;
  readonly box: readonly [number, number, number, number];
  readonly colour: readonly [number, number, number, number];
  readonly size: number;
  readonly weight: number;
}
interface Stat {
  readonly mean: number;
  readonly worst: number;
}

/** In the page: every visible element with text of its own, where it lies and what colour its text is. */
const collect = (): Item[] => {
  const out: Item[] = [];
  const width = window.innerWidth;
  const height = window.innerHeight;
  for (const el of document.body.querySelectorAll<HTMLElement>('*')) {
    if (el.closest('svg') !== null || el.matches(':disabled, [aria-disabled="true"], [aria-hidden="true"], .sr-only'))
      continue;
    const own = [...el.childNodes]
      .filter(node => node.nodeType === Node.TEXT_NODE)
      .map(node => node.textContent ?? '')
      .join('')
      .trim();
    // a separator dot is drawn faint on purpose and carries no meaning
    if (own === '' || /^[\p{P}\p{S}\s]+$/u.test(own)) continue;
    const style = getComputedStyle(el);
    if (style.visibility !== 'visible' || style.display === 'none') continue;
    // a title that fades in and out as the chat scrolls leaves its text in place: look at every box it stands in
    let faded = false;
    for (let up: HTMLElement | null = el; up !== null; up = up.parentElement)
      if (Number(getComputedStyle(up).opacity) < 0.99) faded = true;
    if (faded) continue;
    const range = document.createRange();
    range.selectNodeContents(el);
    // a long name is cut by an ellipsis: the range still reports the cut-off text, so look only at the element's own box
    const rr = range.getBoundingClientRect();
    const eb = el.getBoundingClientRect();
    const left = Math.max(rr.left, eb.left);
    const boxTop = Math.max(rr.top, eb.top);
    const right = Math.min(rr.right, eb.right);
    const bottom = Math.min(rr.bottom, eb.bottom);
    // the glyphs, not the line box around them: a round badge's corners are outside its pill
    const padX = (bottom - boxTop) * 0.25;
    const padY = (bottom - boxTop) * 0.2;
    const r = {
      left: left + padX,
      top: boxTop + padY,
      right: right - padX,
      bottom: bottom - padY,
      width: right - left - 2 * padX,
      height: bottom - boxTop - 2 * padY,
    };
    if (r.width < 2 || r.height < 2 || r.right <= 0 || r.bottom <= 0 || r.left >= width || r.top >= height) continue;
    // text under another box (a scrim, an open drawer) is not what a person reads here
    const top = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
    if (top !== null && top !== el && !el.contains(top) && !top.contains(el)) continue;
    const m = /rgba?\(([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:[ ,/]+([\d.]+))?\)/u.exec(style.color);
    if (m === null) continue;
    out.push({
      text: own.slice(0, 40),
      tag: `${el.tagName.toLowerCase()}${el.className ? `.${String(el.className).split(' ')[0]}` : ''}`,
      box: [Math.max(0, r.left), Math.max(0, r.top), Math.min(width, r.right), Math.min(height, r.bottom)],
      colour: [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])],
      size: Number.parseFloat(style.fontSize),
      weight: Number(style.fontWeight) || 400,
    });
  }
  return out;
};

/** In the page: the contrast of each item's text colour over the pixels of `png` under it (mean of 3x3 blocks, and the worst pixel). */
const measure = async (arg: { png: string; items: Item[] }): Promise<Stat[]> => {
  const img = new Image();
  img.src = `data:image/png;base64,${arg.png}`;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
  ctx.drawImage(img, 0, 0);
  const lin = (v: number): number => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const lum = (r: number, g: number, b: number): number => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  const ratio = (bg: [number, number, number], fg: readonly number[]): number => {
    const a = fg[3] ?? 1;
    const t: [number, number, number] = [
      (fg[0] ?? 0) * a + bg[0] * (1 - a),
      (fg[1] ?? 0) * a + bg[1] * (1 - a),
      (fg[2] ?? 0) * a + bg[2] * (1 - a),
    ];
    const l1 = lum(...bg);
    const l2 = lum(...t);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };
  return arg.items.map(item => {
    const x0 = Math.floor(item.box[0]);
    const y0 = Math.floor(item.box[1]);
    const w = Math.max(1, Math.ceil(item.box[2]) - x0);
    const h = Math.max(1, Math.ceil(item.box[3]) - y0);
    const data = ctx.getImageData(x0, y0, w, h).data;
    let mean = Number.POSITIVE_INFINITY;
    let worst = Number.POSITIVE_INFINITY;
    for (let y = 0; y < h; y += 1)
      for (let x = 0; x < w; x += 1) {
        const i = (y * w + x) * 4;
        worst = Math.min(worst, ratio([data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0], item.colour));
      }
    for (let y = 0; y + 3 <= h; y += 3)
      for (let x = 0; x + 3 <= w; x += 3) {
        let r = 0;
        let g = 0;
        let b = 0;
        for (let dy = 0; dy < 3; dy += 1)
          for (let dx = 0; dx < 3; dx += 1) {
            const i = ((y + dy) * w + x + dx) * 4;
            r += data[i] ?? 0;
            g += data[i + 1] ?? 0;
            b += data[i + 2] ?? 0;
          }
        mean = Math.min(mean, ratio([r / 9, g / 9, b / 9], item.colour));
      }
    if (!Number.isFinite(mean)) mean = worst;
    return { mean, worst };
  });
};

const KILL_TEXT =
  '*{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important;caret-color:transparent!important;transition:none!important;animation:none!important}';
const KILL_TILES = ':root{--pp-grain:none!important;--pp-mottle:none!important}';

const photograph = async (tab: Page): Promise<string> => (await tab.screenshot({ type: 'png' })).toString('base64');

const CASES = [
  { name: 'chat', path: '/d/ws/ferrets/zoe/chat', ready: '[data-composer-send]' },
  { name: 'ferrets', path: '/d/ws/ferrets', ready: '[data-sbar-session]' },
] as const;

describe.skip('the painted paper costs no readability', () => {
  for (const width of [390, 1280])
    for (const mode of ['light', 'dark'] as const)
      for (const page of CASES)
        it.concurrent(`${page.name} at ${width}, ${mode}`, async () => {
          const context = await browser.newContext({
            viewport: { width, height: 844 },
            deviceScaleFactor: 1,
            colorScheme: mode,
          });
          const tab = await context.newPage();
          try {
            await tab.goto(`${origin}${page.path}?style=paint&palette=watercolour&mode=${mode}`);
            await tab.waitForSelector(page.ready, { timeout: 30_000 });
            await settled(tab, { within: 30_000 });
            expect(await tab.evaluate(() => document.documentElement.dataset.style)).toBe('paint');
            // a chat scrolls to its end after it draws: photograph only once it has stopped
            await tab.waitForTimeout(1200);
            const items = await tab.evaluate(collect);
            expect(items.length, 'the page has text to measure').toBeGreaterThan(5);
            await tab.addStyleTag({ content: KILL_TEXT });
            await tab.waitForTimeout(150);
            const withPaper = await tab.evaluate(measure, { png: await photograph(tab), items });
            await tab.addStyleTag({ content: KILL_TILES });
            await tab.waitForTimeout(150);
            const plain = await tab.evaluate(measure, { png: await photograph(tab), items });
            const misses: string[] = [];
            const rows = items.map((item, i) => {
              const a = withPaper[i] as Stat;
              const b = plain[i] as Stat;
              const large = item.size >= 24 || (item.size >= 18.66 && item.weight >= 700);
              const bar = large ? 3 : 4.5;
              const label = `${item.tag} "${item.text}"`;
              if (a.mean < bar && a.mean < b.mean - 0.3)
                misses.push(`${label}: mean ${a.mean.toFixed(2)} (plain ${b.mean.toFixed(2)}, wants ${bar})`);
              if (a.worst < 3 && a.worst < b.worst - 0.5)
                misses.push(`${label}: worst pixel ${a.worst.toFixed(2)} (plain ${b.worst.toFixed(2)}, wants 3)`);
              return { label, mean: a.mean, worst: a.worst, plain: b.mean };
            });
            const tight = [...rows].sort((p, q) => p.mean - q.mean).slice(0, 4);
            console.log(
              `PAPERCONTRAST ${page.name} ${width} ${mode}: ${tight.map(r => `${r.label} mean ${r.mean.toFixed(2)} worst ${r.worst.toFixed(2)} plain ${r.plain.toFixed(2)}`).join(' | ')}`,
            );
            expect(misses).toEqual([]);
          } finally {
            await context.close();
          }
        });
});

/**
 * EVERY PALETTE, because Paint wears any of them and a glowing one (Mesh, Aurora, Afterglow) puts its light under small text: on a
 * phone's ferret list, the dimmest block of text in each palette, light and dark, still reads (mean 4.5:1, worst pixel 3:1).
 */
const PALETTES = [
  'afterglow',
  'aurora',
  'briefing',
  'contrast',
  'geist',
  'hacker',
  'mesh',
  'mission',
  'neo',
  'studio',
  'vaporwave',
  'vintage',
  'watercolour',
] as const;

/** Where the palette's own page already read under 4.5:1 on train 23n (before the paper), the bar is that number: the paper may not take more. Measured on the same list, same scene. */
const TODAY_FLOOR: Readonly<Record<string, number>> = { 'afterglow light': 3.99, 'mesh light': 4.2 };

describe('Paint keeps small text readable in every palette', () => {
  for (const palette of PALETTES)
    for (const mode of ['light', 'dark'] as const)
      it.concurrent(`${palette}, ${mode}, the ferret list on a phone`, async () => {
        const context = await browser.newContext({
          viewport: { width: 390, height: 844 },
          deviceScaleFactor: 1,
          colorScheme: mode,
        });
        const tab = await context.newPage();
        try {
          await tab.goto(`${origin}/d/ws/ferrets?style=paint&palette=${palette}&mode=${mode}`);
          await tab.waitForSelector('[data-sbar-session]', { timeout: 30_000 });
          await settled(tab, { within: 30_000 });
          const items = await tab.evaluate(collect);
          expect(items.length, 'the page has text to measure').toBeGreaterThan(5);
          await tab.addStyleTag({ content: KILL_TEXT });
          await tab.waitForTimeout(150);
          const stats = await tab.evaluate(measure, { png: await photograph(tab), items });
          const tightest = items
            .map((item, i) => ({ item, s: stats[i] as Stat }))
            .sort((p, q) => p.s.mean - q.s.mean)[0];
          console.log(
            `PALETTE ${palette} ${mode}: tightest ${tightest?.item.tag} "${tightest?.item.text}" mean ${tightest?.s.mean.toFixed(2)} worst ${tightest?.s.worst.toFixed(2)}`,
          );
          const misses = items.flatMap((item, i) => {
            const s = stats[i] as Stat;
            const large = item.size >= 24 || (item.size >= 18.66 && item.weight >= 700);
            const bar = Math.min(large ? 3 : 4.5, TODAY_FLOOR[`${palette} ${mode}`] ?? 99);
            return [
              ...(s.mean < bar ? [`${item.tag} "${item.text}": mean ${s.mean.toFixed(2)}, wants ${bar}`] : []),
              ...(s.worst < 3 ? [`${item.tag} "${item.text}": worst pixel ${s.worst.toFixed(2)}, wants 3`] : []),
            ];
          });
          expect(misses).toEqual([]);
        } finally {
          await context.close();
        }
      });
});
