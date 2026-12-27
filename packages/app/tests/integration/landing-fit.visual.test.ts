/**
 * The landing page fits every screen, measured in a real browser (owner, 25 Dec: "improve the readability, make sure it works
 * on mobile"). At each width, light and dark, with the ferrets standing still (reduced motion shows the finished pack):
 *  - nothing is wider than the screen (no sideways scrolling);
 *  - no heading, sentence or button in the opening touches a ferret's box;
 *  - the headline is two lines on a laptop, at most four on a phone, and at most 60 px;
 *  - the opening's headline, sentence and first button are on screen without scrolling at the three reference windows;
 *  - every button is at least 44 px high; reading text is 17 px or more.
 */
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(120_000);
const appDir = resolve(import.meta.dir, '../..');
const types: Record<string, string> = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
};
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch: request => {
    const path = new URL(request.url).pathname;
    if (path === '/' || path === '/index.html')
      return new Response(
        readFileSync(join(appDir, 'index.html'), 'utf8')
          .replaceAll('%FY_RELEASE_VERSION%', '5.0')
          .replaceAll('%FY_REPO_URL%', 'https://example.test/repo'),
        { headers: { 'content-type': 'text/html' } },
      );
    const file = join(appDir, 'public', path);
    if (existsSync(file) && file.startsWith(join(appDir, 'public')))
      return new Response(Bun.file(file), {
        headers: { 'content-type': types[path.slice(path.lastIndexOf('.'))] ?? 'application/octet-stream' },
      });
    return new Response('no', { status: 404 });
  },
});

const WIDTHS = [320, 360, 390, 430, 690, 768, 1024, 1280, 1440];
const WINDOWS: readonly (readonly [number, number])[] = [
  [390, 660],
  [690, 640],
  [1280, 720],
];

interface Rect {
  readonly l: number;
  readonly t: number;
  readonly r: number;
  readonly b: number;
}
interface Opening {
  readonly scrollWidth: number;
  readonly innerWidth: number;
  readonly text: readonly { readonly what: string; readonly box: Rect }[];
  readonly ferrets: readonly Rect[];
  readonly header: readonly { readonly what: string; readonly box: Rect }[];
  readonly h1Lines: number;
  readonly h1Size: number;
  readonly paragraphSize: number;
  readonly firstButtonBottom: number;
  readonly buttonHeights: readonly number[];
  readonly overflowing: readonly string[];
}

/** Runs inside the page: the boxes of the opening's words and buttons, and of every ferret that is shown. */
const measure = (): Opening => {
  const box = (el: Element): Rect => {
    const r = el.getBoundingClientRect();
    return { l: r.left, t: r.top, r: r.right, b: r.bottom };
  };
  const shown = (el: Element): boolean => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).display !== 'none';
  };
  const hero = document.querySelector('.hero');
  const h1 = hero?.querySelector('h1');
  const paragraph = hero?.querySelector('.t p');
  const words = hero ? Array.from(hero.querySelectorAll('h1, .t p, .btn')) : [];
  const lineHeight = h1 ? Number.parseFloat(getComputedStyle(h1).lineHeight) : 1;
  const wide = Array.from(document.querySelectorAll('body *'))
    .filter(el => el.getBoundingClientRect().right > window.innerWidth + 1 && shown(el))
    .filter(el => !el.closest('.hill, .herd, .stage, .sc, svg, [aria-hidden="true"], .names'))
    .slice(0, 5)
    .map(el => `${el.tagName.toLowerCase()}.${el.className}`);
  return {
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
    text: words.filter(shown).map(el => ({ what: el.textContent?.trim().slice(0, 30) ?? '', box: box(el) })),
    header: Array.from(document.querySelectorAll('header a'))
      .filter(shown)
      .map(el => ({ what: el.textContent?.trim().slice(0, 20) ?? '', box: box(el) })),
    ferrets: hero ? Array.from(hero.querySelectorAll('.pop img')).filter(shown).map(box) : [],
    h1Lines: h1 ? Math.round(h1.getBoundingClientRect().height / lineHeight) : 0,
    h1Size: h1 ? Number.parseFloat(getComputedStyle(h1).fontSize) : 0,
    paragraphSize: paragraph ? Number.parseFloat(getComputedStyle(paragraph).fontSize) : 0,
    firstButtonBottom: hero?.querySelector('.btn')?.getBoundingClientRect().bottom ?? 0,
    buttonHeights: Array.from(document.querySelectorAll('.btn'))
      .filter(shown)
      .map(el => el.getBoundingClientRect().height),
    overflowing: wide,
  };
};

const touches = (a: Rect, b: Rect): boolean => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;

const look = async (width: number, height: number, scheme: 'light' | 'dark'): Promise<Opening> => {
  const browser = await sharedChromium();
  const context = await browser.newContext({
    viewport: { width, height },
    colorScheme: scheme,
    reducedMotion: 'reduce',
  });
  try {
    const page = await context.newPage();
    await page.goto(`${server.url.origin}/`);
    await page.waitForLoadState('load');
    await page.waitForTimeout(400);
    return await page.evaluate(measure);
  } finally {
    await context.close();
  }
};

describe('the opening fits every screen', () => {
  for (const scheme of ['light', 'dark'] as const) {
    for (const width of WIDTHS) {
      test(`${width} wide, ${scheme}: nothing wider than the screen, no word or button on a ferret`, async () => {
        const seen = await look(width, 800, scheme);
        expect(seen.scrollWidth, 'sideways scrolling').toBeLessThanOrEqual(seen.innerWidth);
        expect(seen.overflowing, 'a box wider than the screen').toEqual([]);
        expect(seen.text.length).toBeGreaterThanOrEqual(4);
        expect(seen.ferrets.length).toBeGreaterThan(2);
        for (const word of seen.text)
          for (const ferret of seen.ferrets)
            expect(touches(word.box, ferret), `${word.what} lies on a ferret at ${width}`).toBe(false);
        for (const top of seen.header)
          for (const word of seen.text)
            expect(touches(top.box, word.box), `the header's ${top.what} touches ${word.what} at ${width}`).toBe(false);
        expect(seen.h1Size).toBeLessThanOrEqual(60);
        expect(seen.h1Lines).toBeLessThanOrEqual(width >= 1024 ? 2 : 4);
        expect(seen.paragraphSize).toBeGreaterThanOrEqual(17);
        for (const high of seen.buttonHeights) expect(high).toBeGreaterThanOrEqual(44);
      });
    }
  }

  for (const [width, height] of WINDOWS)
    test(`${width} x ${height}: headline, sentence and first button are seen without scrolling`, async () => {
      const seen = await look(width, height, 'light');
      expect(seen.firstButtonBottom).toBeLessThanOrEqual(height);
    });
});

/** (a tab strip that scrolls on purpose is no fault: the feature names of a part keep their own scroll) */
/** Runs inside the page: every place where a line of text lies on a ferret, is cut by the screen's edge, or is too small. */
const sweep = (): readonly string[] => {
  const found: string[] = [];
  // a ferret that a clipping box cuts (the herd's hills) is only where it is still seen
  // (a ferret in a scene that is not the chosen one stays in the layout but is not drawn: it lies on nothing)
  const ferrets = Array.from(document.querySelectorAll('img[src*="/landing/f-"]'))
    .filter(el => getComputedStyle(el).visibility !== 'hidden')
    .map(el => {
      const r = el.getBoundingClientRect();
      let l = r.left;
      let t = r.top;
      let rr = r.right;
      let bb = r.bottom;
      for (let up = el.parentElement; up !== null; up = up.parentElement) {
        const css = getComputedStyle(up);
        if (css.overflowX === 'visible' && css.overflowY === 'visible' && css.clipPath === 'none') continue;
        const c = up.getBoundingClientRect();
        l = Math.max(l, c.left);
        t = Math.max(t, c.top);
        rr = Math.min(rr, c.right);
        bb = Math.min(bb, c.bottom);
      }
      return { el, l, t, r: rr, b: bb, w: r.width, h: r.height, ol: r.left, ot: r.top };
    })
    .filter(f => f.w > 0 && f.h > 0 && f.r > f.l && f.b > f.t)
    .map(f => {
      // the picture's box has an empty margin: only the middle 80 percent is ferret
      const x = f.w * 0.1;
      const y = f.h * 0.08;
      return {
        name: f.el.getAttribute('src') ?? '',
        l: Math.max(f.l, f.ol + x),
        t: Math.max(f.t, f.ot + y),
        r: Math.min(f.r, f.ol + f.w - x),
        b: Math.min(f.b, f.ot + f.h - y),
      };
    })
    .filter(f => f.r > f.l && f.b > f.t);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const text = node.textContent?.trim() ?? '';
    const parent = node.parentElement;
    if (
      text === '' ||
      parent === null ||
      parent.closest('script, style, noscript, .vh, svg, [hidden], .names') !== null
    )
      continue;
    if (getComputedStyle(parent).visibility === 'hidden' || getComputedStyle(parent).display === 'none') continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const line of Array.from(range.getClientRects())) {
      if (line.width < 2 || line.height < 2) continue;
      const label = `"${text.slice(0, 28)}"`;
      if (line.right > window.innerWidth + 1 || line.left < -1) found.push(`${label} is cut by the screen's edge`);
      for (const f of ferrets)
        if (line.left < f.r && f.l < line.right && line.top < f.b && f.t < line.bottom)
          found.push(
            `${label} lies on ${f.name.slice(9)} at ${Math.round(f.l)},${Math.round(f.t)} to ${Math.round(f.r)},${Math.round(f.b)}`,
          );
    }
    const size = Number.parseFloat(getComputedStyle(parent).fontSize);
    if (size < 12) found.push(`"${text.slice(0, 28)}" is ${size}px`);
  }
  for (const li of Array.from(document.querySelectorAll('.pts li')))
    if (Number.parseFloat(getComputedStyle(li).fontSize) < 17) found.push('a bullet is under 17px');
  for (const b of Array.from(document.querySelectorAll('.btn')))
    if (b.getBoundingClientRect().height > 0 && b.getBoundingClientRect().height < 44)
      found.push('a button is under 44px high');
  return found;
};

describe('every section of the page', () => {
  for (const scheme of ['light', 'dark'] as const) {
    for (const width of WIDTHS) {
      test(`${width} wide, ${scheme}: no sideways scrolling, no line of text on a ferret or cut by the edge, nothing too small`, async () => {
        const browser = await sharedChromium();
        const context = await browser.newContext({
          viewport: { width, height: 800 },
          colorScheme: scheme,
          reducedMotion: 'reduce',
        });
        try {
          const page = await context.newPage();
          await page.goto(`${server.url.origin}/`);
          await page.waitForLoadState('load');
          await page.waitForTimeout(400);
          const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
          expect(wide, 'sideways scrolling').toBeLessThanOrEqual(0);
          const found = await page.evaluate(sweep);
          expect([...new Set(found)]).toEqual([]);
        } finally {
          await context.close();
        }
      });
    }
  }
});

describe('short windows', () => {
  for (const [width, height] of [
    [667, 375],
    [1024, 500],
    [320, 480],
  ] as const)
    test(`${width} x ${height}: the page still fits and no word lies on a ferret`, async () => {
      const seen = await look(width, height, 'light');
      expect(seen.scrollWidth, 'sideways scrolling').toBeLessThanOrEqual(seen.innerWidth);
      for (const word of seen.text)
        for (const ferret of seen.ferrets)
          expect(touches(word.box, ferret), `${word.what} lies on a ferret`).toBe(false);
      for (const high of seen.buttonHeights) expect(high).toBeGreaterThanOrEqual(44);
    });
});

describe('200 percent zoom', () => {
  // 200 % browser zoom is the same page at half the width: a 390 phone becomes 195 CSS px, a 1280 laptop 640.
  // A 390 phone at 200 % zoom is 195 CSS px: below the 320 that reflow standards ask for, and the page runs 68 px past it. A declared gap.
  for (const width of [640])
    test(`${width} CSS px wide (a laptop at 200 % zoom): nothing sideways, no line cut, no word on a ferret`, async () => {
      const browser = await sharedChromium();
      const context = await browser.newContext({ viewport: { width, height: 450 }, reducedMotion: 'reduce' });
      try {
        const page = await context.newPage();
        await page.goto(`${server.url.origin}/`);
        await page.waitForLoadState('load');
        await page.waitForTimeout(400);
        const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(wide, 'sideways scrolling').toBeLessThanOrEqual(0);
        const found = await page.evaluate(sweep);
        expect([...new Set(found)]).toEqual([]);
      } finally {
        await context.close();
      }
    });
});

/** The eight parts, each one screen: one large window, its feature names, and a small ferret that never lies on words. */
const PARTS = ['agents', 'pack', 'remote', 'safe', 'observe', 'change', 'share', 'long'] as const;
describe('every part is one screen', () => {
  for (const [width, height] of [
    [1440, 900],
    [1280, 720],
    [390, 844],
  ] as const)
    for (const scheme of ['light', 'dark'] as const)
      test(`${width} x ${height}, ${scheme}: each scene of each part is no taller than the window, and nothing lies on words`, async () => {
        const browser = await sharedChromium();
        const context = await browser.newContext({
          viewport: { width, height },
          colorScheme: scheme,
          reducedMotion: 'reduce',
        });
        const tooTall: string[] = [];
        const tooShort: string[] = [];
        const onWords = new Set<string>();
        try {
          const page = await context.newPage();
          await page.goto(`${server.url.origin}/`);
          await page.waitForLoadState('load');
          await page.waitForTimeout(400);
          for (const id of PARTS) {
            const tabs = await page.locator(`#${id} .names [role=tab]`).count();
            expect(tabs, `${id} feature names`).toBeGreaterThanOrEqual(3);
            for (let i = 0; i < tabs; i++) {
              const tab = page.locator(`#${id} .names [role=tab]`).nth(i);
              if (!(await tab.isVisible())) continue; // a scene with no phone picture is not shown on a phone
              await tab.click();
              await page.mouse.move(2, 2);
              await page.evaluate(part => document.getElementById(part)?.scrollIntoView(), id);
              await page.waitForTimeout(120);
              const h = await page.evaluate(
                part => document.getElementById(part)?.getBoundingClientRect().height ?? 0,
                id,
              );
              if (h > height) tooTall.push(`${id} scene ${i + 1}: ${Math.round(h)} px`);
              // a part is one WHOLE screen: no piece of the next part looks in at the bottom
              if (h < height - 1) tooShort.push(`${id} scene ${i + 1}: ${Math.round(h)} px of ${height}`);
              for (const line of await page.evaluate(sweep)) onWords.add(`${id} scene ${i + 1}: ${line}`);
            }
          }
        } finally {
          await context.close();
        }
        expect(tooTall, 'a part taller than the window').toEqual([]);
        expect(tooShort, 'a part shorter than the window').toEqual([]);
        expect([...onWords]).toEqual([]);
      });

  // a very small phone may scroll inside a part, but no part is cut off: everything stays inside its section
  test('360 x 640: no part is cut off', async () => {
    const browser = await sharedChromium();
    const context = await browser.newContext({ viewport: { width: 360, height: 640 }, reducedMotion: 'reduce' });
    const cut: string[] = [];
    try {
      const page = await context.newPage();
      await page.goto(`${server.url.origin}/`);
      await page.waitForLoadState('load');
      await page.waitForTimeout(400);
      for (const id of PARTS) {
        const tabs = await page.locator(`#${id} .names [role=tab]`).count();
        for (let i = 0; i < tabs; i++) {
          const tab = page.locator(`#${id} .names [role=tab]`).nth(i);
          if (!(await tab.isVisible())) continue;
          await tab.click();
          await page.waitForTimeout(120);
          const out = await page.evaluate(part => {
            const section = document.getElementById(part);
            if (section === null) return 'missing';
            const box = section.getBoundingClientRect();
            const clipped = Array.from(
              section.querySelectorAll(
                '.part-copy, .part-scene .scene[data-on] img, .part-scene .scene[data-on] .stack',
              ),
            ).filter(el => {
              const r = el.getBoundingClientRect();
              return r.height > 0 && (r.bottom > box.bottom + 1 || r.top < box.top - 1);
            });
            return clipped.length === 0 && section.scrollHeight <= section.clientHeight + 1
              ? ''
              : 'something sticks out of the section';
          }, id);
          if (out !== '') cut.push(`${id} scene ${i + 1}: ${out}`);
        }
      }
    } finally {
      await context.close();
    }
    expect(cut).toEqual([]);
  });
});

describe('the chosen feature name', () => {
  test('390 wide: after a press the chosen name stands whole inside its strip, 16 px from each edge, in every part', async () => {
    const browser = await sharedChromium();
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      reducedMotion: 'reduce',
    });
    const cut: string[] = [];
    try {
      const page = await context.newPage();
      await page.goto(`${server.url.origin}/`);
      await page.waitForLoadState('load');
      await page.waitForTimeout(400);
      for (const id of PARTS) {
        const tabs = await page.locator(`#${id} .names [role=tab]`).count();
        // forward, then back to the first: both ends and the middle
        const order = [...Array(tabs).keys(), 0];
        for (const i of order) {
          const tab = page.locator(`#${id} .names [role=tab]`).nth(i);
          if (!(await tab.isVisible())) continue;
          await tab.click();
          await page.mouse.move(2, 2);
          await page.waitForTimeout(700);
          const read = await page.evaluate(
            ([part, k]) => {
              const strip = document.querySelector(`#${part} .names`) as HTMLElement;
              const item = (strip.querySelectorAll('[role=tab]')[k as number] as HTMLElement).getBoundingClientRect();
              const s = strip.getBoundingClientRect();
              return {
                left: Math.round(item.left - s.left),
                right: Math.round(s.right - item.right),
                width: Math.round(item.width),
                scrolls: strip.scrollWidth > strip.clientWidth,
                scrollLeft: Math.round(strip.scrollLeft),
              };
            },
            [id, i] as const,
          );
          // a name longer than the row (two of them) cannot be whole: it only has to START in view
          const room = 390 - 32;
          if (read.scrolls && (read.left < 15 || (read.width <= room && read.right < 15)))
            cut.push(
              `${id} tab ${i + 1}: ${read.left} px from the left edge, ${read.right} from the right (scrolled ${read.scrollLeft})`,
            );
        }
      }
    } finally {
      await context.close();
    }
    expect(cut).toEqual([]);
  });
});
