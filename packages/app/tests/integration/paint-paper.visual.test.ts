/**
 * THE PAINTED PAPER COSTS NO READABILITY, measured on the pixels the browser drew (owner, 2026-12-22 "Strong": grain on the page
 * ground, the header, the ferret column and the hills; Paint is the look every device starts on). The real app over the invented
 * fake machine (`fixtures/mobile-scene.tsx`), Watercolour: the chat at a desk's width and the ferret list at a phone's, light and
 * dark (the composer's status line stands on the hills); then all 13 palettes on the phone's ferret list, one page per mode.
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

/** Two animation frames: what a style or palette change needs to be drawn, instead of a fixed pause. */
const frames = (tab: Page): Promise<void> =>
  tab.evaluate(
    () =>
      new Promise<void>(done => {
        requestAnimationFrame(() => requestAnimationFrame(() => done()));
      }),
  );

/** Waits until nothing on the page that scrolls has moved for four frames in a row (a chat scrolls to its end after it draws). */
const scrollStill = (tab: Page): Promise<void> =>
  tab.evaluate(async () => {
    const frame = (): Promise<void> => new Promise(done => requestAnimationFrame(() => done()));
    const scrollers = [...document.querySelectorAll<HTMLElement>('*')].filter(
      el => el.scrollHeight > el.clientHeight + 1 && getComputedStyle(el).overflowY !== 'visible',
    );
    let last = '';
    let same = 0;
    for (let i = 0; i < 180 && same < 4; i += 1) {
      await frame();
      const now = scrollers.map(el => el.scrollTop).join(',');
      same = now === last ? same + 1 : 0;
      last = now;
    }
  });

/** Opens one page, in one look, ready to be measured. */
const openPage = async (path: string, ready: string, width: number, mode: 'light' | 'dark') => {
  const context = await browser.newContext({
    viewport: { width, height: 844 },
    deviceScaleFactor: 1,
    colorScheme: mode,
  });
  const tab = await context.newPage();
  await tab.goto(`${origin}${path}?style=paint&palette=watercolour&mode=${mode}`);
  await tab.waitForSelector(ready, { timeout: 30_000 });
  await settled(tab, { within: 30_000 });
  // no colour is ever half-way between two palettes when it is read
  await tab.addStyleTag({ content: '*{transition:none!important;animation:none!important}' });
  await scrollStill(tab);
  expect(await tab.evaluate(() => document.documentElement.dataset.style)).toBe('paint');
  return { context, tab };
};

/** The page's text hidden (and shown again): the ground under the words is what is photographed. */
const hideText = (tab: Page, hidden: boolean): Promise<void> =>
  tab.evaluate(
    ({ css, hide }) => {
      let style = document.getElementById('pp-kill') as HTMLStyleElement | null;
      if (style === null) {
        style = document.createElement('style');
        style.id = 'pp-kill';
        style.textContent = css;
        document.head.append(style);
      }
      style.disabled = !hide;
    },
    { css: KILL_TEXT, hide: hidden },
  );

// The default look, where the owner chose "Strong": the paper against the same page without its tiles, on the chat (the composer's
// status line stands on the hills) and the ferret list, phone and desk (four pages; the others are the same rules at another size).
const WATERCOLOUR = [
  { name: 'chat', path: '/d/ws/ferrets/zoe/chat', ready: '[data-composer-send]', width: 1280, mode: 'light' },
  { name: 'chat', path: '/d/ws/ferrets/zoe/chat', ready: '[data-composer-send]', width: 1280, mode: 'dark' },
  { name: 'ferrets', path: '/d/ws/ferrets', ready: '[data-sbar-session]', width: 390, mode: 'light' },
  { name: 'ferrets', path: '/d/ws/ferrets', ready: '[data-sbar-session]', width: 390, mode: 'dark' },
] as const;

describe('the painted paper costs no readability', () => {
  for (const c of WATERCOLOUR)
    it.concurrent(`${c.name} at ${c.width}, ${c.mode}`, async () => {
      const { context, tab } = await openPage(c.path, c.ready, c.width, c.mode);
      try {
        const items = await tab.evaluate(collect);
        expect(items.length, 'the page has text to measure').toBeGreaterThan(5);
        await hideText(tab, true);
        await frames(tab);
        const withPaper = await tab.evaluate(measure, { png: await photograph(tab), items });
        await tab.addStyleTag({ content: KILL_TILES });
        await frames(tab);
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
          `PAPERCONTRAST ${c.name} ${c.width} ${c.mode}: ${tight.map(r => `${r.label} mean ${r.mean.toFixed(2)} worst ${r.worst.toFixed(2)} plain ${r.plain.toFixed(2)}`).join(' | ')}`,
        );
        expect(misses).toEqual([]);
      } finally {
        await context.close();
      }
    });
});

// THE STATUS SHAPE IS THE SIGNAL for a person who cannot tell the colours (status-mark.tsx: circle = working, diamond = waiting, square =
// finished, "must not follow the theme"). Paint draws the working dot softer and bigger; it must never do that to the other two. Read
// from the computed style of the drawn ferret list, stopped ferrets shown. Called from ONE existing test below (the browser test count has a cap).
const statusShapes = async (): Promise<Record<string, string[]>> => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'light' });
  // the stopped ferrets are hidden until "Show stopped" is ticked; this device has ticked it
  await context.addInitScript(() => {
    localStorage.setItem('fy:app:controls', JSON.stringify({ format: 1, device: { showStopped: true }, scopes: {} }));
  });
  try {
    const tab = await context.newPage();
    await tab.goto(`${origin}/d/ws/ferrets?style=paint&palette=watercolour&mode=light`);
    await tab.waitForSelector('[data-sbar-session]', { timeout: 30_000 });
    await settled(tab, { within: 30_000 });
    return await tab.evaluate(() => {
      const out: Record<string, Set<string>> = {};
      for (const wrapper of document.querySelectorAll<HTMLElement>("[data-sbar-session] [role='img']")) {
        const dot = wrapper.firstElementChild;
        const label = wrapper.getAttribute('aria-label') ?? '';
        // other images in a row (a ring, an icon) are not status marks: a mark's words start with its class
        if (!(dot instanceof HTMLElement) || !/^(active|waiting|finished)/u.test(label)) continue;
        const style = getComputedStyle(dot);
        const kind = label.startsWith('active') ? 'working' : label.startsWith('waiting') ? 'waiting' : 'finished';
        const round = style.borderTopLeftRadius.includes('%') || Number.parseFloat(style.borderTopLeftRadius) > 3;
        const rotated = style.transform !== 'none' || style.rotate !== 'none';
        const shape = rotated ? 'diamond' : round ? 'circle' : 'square';
        // a bigger-by-scale mark is told apart from a plain one by its scale, which only the working dot may carry
        const tag = kind !== 'working' && style.scale !== 'none' ? `${shape}+scaled` : shape;
        const seen = out[kind] ?? new Set<string>();
        seen.add(tag);
        out[kind] = seen;
      }
      return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v]]));
    });
  } finally {
    await context.close();
  }
};

/**
 * EVERY PALETTE, because Paint wears any of them and a glowing one (Mesh, Aurora, Afterglow) puts its light under small text: on a
 * phone's ferret list, the dimmest block of text in each palette, light and dark, still reads (mean 4.5:1, worst pixel 3:1). ONE page
 * per mode: the palette is set on <html> the way the app sets it (`data-palette`), and the test checks that the page's own `--bg`
 * really changed, so thirteen different palettes are measured and not one thirteen times.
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
const TODAY_FLOOR: Readonly<Record<string, number>> = { 'afterglow light': 4.2, 'mesh light': 3.99 };

/**
 * The palettes are dealt into runs of neighbours, each run its own page, and the runs overlap: a page measured 13 palettes one after
 * another (10 s), three pages measure about four each. Every palette is still measured once, in each mode, on a page with a lead-in:
 * a run after the first starts by SETTING the palette before it (not measured) so the check "each palette draws its own ground, not its
 * neighbour's" compares the very same pairs as one page of thirteen did.
 */
const RUNS = [
  [0, 5],
  [5, 9],
  [9, PALETTES.length],
] as const;

describe('Paint keeps small text readable in every palette', () => {
  for (const mode of ['light', 'dark'] as const)
    for (const [from, to] of RUNS)
      it.concurrent(`palettes ${String(from + 1)} to ${String(to)} of ${String(PALETTES.length)}, ${mode}, the ferret list on a phone`, async () => {
        const { context, tab } = await openPage('/d/ws/ferrets', '[data-sbar-session]', 390, mode);
        try {
          if (mode === 'light' && from === 0)
            expect(await statusShapes(), 'working is a circle, waiting a diamond, finished a square').toEqual({
              working: ['circle'],
              waiting: ['diamond'],
              finished: ['square'],
            });
          const misses: string[] = [];
          const grounds: string[] = [];
          // The lead-in: the palette before this run, set and its ground read, nothing measured.
          const lead = PALETTES[from - 1];
          if (lead !== undefined) {
            await tab.evaluate(name => {
              document.documentElement.dataset.palette = name;
            }, lead);
            await frames(tab);
            grounds.push(
              await tab.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()),
            );
          }
          for (const palette of PALETTES.slice(from, to)) {
            await hideText(tab, false);
            await tab.evaluate(name => {
              document.documentElement.dataset.palette = name;
            }, palette);
            await frames(tab);
            grounds.push(
              await tab.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()),
            );
            const items = await tab.evaluate(collect);
            expect(items.length, `${palette}: the page has text to measure`).toBeGreaterThan(5);
            await hideText(tab, true);
            await frames(tab);
            const stats = await tab.evaluate(measure, { png: await photograph(tab), items });
            const tightest = items
              .map((item, i) => ({ item, s: stats[i] as Stat }))
              .sort((p, q) => p.s.mean - q.s.mean)[0];
            console.log(
              `PALETTE ${palette} ${mode}: tightest ${tightest?.item.tag} "${tightest?.item.text}" mean ${tightest?.s.mean.toFixed(2)} worst ${tightest?.s.worst.toFixed(2)}`,
            );
            items.forEach((item, i) => {
              const s = stats[i] as Stat;
              const large = item.size >= 24 || (item.size >= 18.66 && item.weight >= 700);
              const bar = Math.min(large ? 3 : 4.5, TODAY_FLOOR[`${palette} ${mode}`] ?? 99);
              if (s.mean < bar)
                misses.push(`${palette} ${mode}: ${item.tag} "${item.text}": mean ${s.mean.toFixed(2)}, wants ${bar}`);
              if (s.worst < 3)
                misses.push(
                  `${palette} ${mode}: ${item.tag} "${item.text}": worst pixel ${s.worst.toFixed(2)}, wants 3`,
                );
            });
          }
          grounds.forEach((bg, i) => {
            const at = from - (lead === undefined ? 0 : 1) + i;
            if (i > 0)
              expect(bg, `${PALETTES[at]} must draw its own ground, not ${PALETTES[at - 1]}'s`).not.toBe(
                grounds[i - 1],
              );
          });
          expect(misses).toEqual([]);
        } finally {
          await context.close();
        }
      });
});
