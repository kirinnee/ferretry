// PROBE (not for a PR): the paper test's own measuring, run on every first-run page. Copied from paint-paper.visual.test.ts.
import type { Page } from 'playwright-core';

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
export const collect = (): Item[] => {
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
    if (own === '') continue;
    const style = getComputedStyle(el);
    if (style.visibility !== 'visible' || style.display === 'none' || Number(style.opacity) < 0.99) continue;
    const range = document.createRange();
    range.selectNodeContents(el);
    const r = range.getBoundingClientRect();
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
export const measure = async (arg: { png: string; items: Item[] }): Promise<Stat[]> => {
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

/** Logs "CONTRAST" rows for text whose block mean is under its bar, or whose worst pixel is under 3, with and without the paper. */
export const contrastOf = async (tab: Page, label: string): Promise<void> => {
  const items = await tab.evaluate(collect);
  const killText = await tab.addStyleTag({ content: KILL_TEXT });
  await tab.waitForTimeout(150);
  const withPaper = await tab.evaluate(measure, { png: await photograph(tab), items });
  const killTiles = await tab.addStyleTag({ content: KILL_TILES });
  await tab.waitForTimeout(150);
  const plain = await tab.evaluate(measure, { png: await photograph(tab), items });
  await killTiles.evaluate(e => e.remove());
  await killText.evaluate(e => e.remove());
  items.forEach((item, i) => {
    const a = withPaper[i] as Stat;
    const b = plain[i] as Stat;
    const large = item.size >= 24 || (item.size >= 18.66 && item.weight >= 700);
    const bar = large ? 3 : 4.5;
    if (a.mean < bar || a.worst < 3 || b.mean - a.mean > 0.3)
      console.log(
        `CONTRAST ${label} ${item.tag} "${item.text}" mean ${a.mean.toFixed(2)} (plain ${b.mean.toFixed(2)}) worst ${a.worst.toFixed(2)} (plain ${b.worst.toFixed(2)}) bar ${bar}`,
      );
  });
};
