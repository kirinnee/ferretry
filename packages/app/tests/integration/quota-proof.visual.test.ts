/** THROWAWAY (never merged): is anything of the quota view cut at the right edge, at 344, 390 and 1280? Invented data. */
import { describe, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);
const scene = visualScene({
  entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'QUOTA',
});
const DIR = process.env.FY_QUOTA_SHOTS_DIR ?? '';
type Cell = { width: number; scheme: 'light' | 'dark'; look: 'paint' | 'flat' };
const url = (path: string, state: string, cell: Cell): string =>
  `${path}?logins=${state}&style=paint&palette=watercolour&mode=${cell.scheme}`;

const measure = () => {
  const root = document.querySelector('[data-quota-together]') ?? document.querySelector('.fy-together')?.parentElement;
  if (!root) return { found: false };
  const scrollerOf = (el: Element): Element => {
    for (let p = el.parentElement; p; p = p.parentElement) {
      const o = getComputedStyle(p).overflowX;
      if (o !== 'visible') return p;
    }
    return document.documentElement;
  };
  const scroller = scrollerOf(root);
  const sr = scroller.getBoundingClientRect();
  const right = scroller === document.documentElement ? window.innerWidth : sr.right;
  let beyond = 0;
  let worst = '';
  for (const el of root.querySelectorAll('*')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0) continue;
    const over = r.right - right;
    if (over > beyond) {
      beyond = over;
      worst = `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)} "${(el.textContent ?? '').slice(0, 30)}"`;
    }
  }
  const card = root.querySelector('.fy-together') ?? root;
  return {
    found: true,
    scroller: `${scroller.tagName.toLowerCase()}.${String(scroller.className).slice(0, 40)}`,
    scrollerClient: scroller.clientWidth,
    scrollerScroll: scroller.scrollWidth,
    rootRight: Math.round(root.getBoundingClientRect().right),
    cardRight: Math.round(card.getBoundingClientRect().right),
    scrollerRight: Math.round(right),
    beyond: Math.round(beyond * 10) / 10,
    worst,
    pageScroll: document.documentElement.scrollWidth,
    pageClient: document.documentElement.clientWidth,
  };
};

describe('quota proof', () => {
  for (const width of [344, 390, 1280])
    for (const [name, path] of [['home', '/d/ws'], ['insights', '/d/ws/insights']] as const)
      it(`${name} at ${width}`, () =>
        scene.open({ width, scheme: 'light', look: 'paint' } as Cell, async (page, run) => {
          await run.goto(url(path, 'busy', { width, scheme: 'light', look: 'paint' }));
          await page.waitForSelector('.fy-together__num', { timeout: 60_000 });
          await settled(page);
          const m = await page.evaluate(measure);
          console.log(`PROOF ${name} ${width} ${JSON.stringify(m)}`);
          await page.screenshot({ path: join(DIR, `proof-${name}-${width}.png`) });
        }));
});
