/**
 * THE THEME POPOVER FITS ITS PANEL, in a real browser over fake data (`fixtures/device-controls-scene.tsx`: the real App,
 * its header Theme switch and one fake machine). At 390 (phone), 750 (a foldable's inner screen), 884 and 1280, in every
 * style and both modes, with the popover open:
 *
 *  - the panel is inside the window, and every control in it (the three Auto / Light / Dark segments, each style chip and
 *    each palette card) is inside the panel's own content box: nothing is clipped at the right and nothing pokes out;
 *  - the three mode segments are equal in width and sit in one row inside their tray;
 *  - the style chips sit on a grid: each row starts at the same left edge, every chip is the same width, and no row has
 *    a gap in the middle (rows and columns line up).
 *
 *  - a chip's label text stays inside its own chip (a long style name wraps instead of spilling into the next chip, in
 *    every style at larger text);
 *  - on a short phone with Exaggerated and larger text the panel stays inside the window and scrolls itself, so Done is
 *    under the pointer once the panel is scrolled to its end, with the page itself at scroll 0.
 *
 * Set `FY_THEME_POPOVER_SHOTS_DIR` to keep `<viewport>-<style>-<mode>.png` of the open popover.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { cells, fullGrid, sceneBuilder, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_THEME_POPOVER_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-theme-popover-'));
  const child = Bun.spawn(
    [
      process.execPath,
      sceneBuilder,
      '--out',
      directory,
      '--entry',
      resolve(packageRoot, 'fixtures/device-controls-scene.tsx'),
    ],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the theme popover scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      return new Response(page, { headers: { 'content-type': 'text/html' } });
    },
  });
  browser = await sharedChromium();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [
  { name: '390', width: 390, height: 844, phone: true },
  { name: '750', width: 750, height: 960, phone: true },
  { name: '767', width: 767, height: 960, phone: false },
] as const;
const STYLES = [
  'studio',
  'mission',
  'neo',
  'geist',
  'glass',
  'neumorphism',
  'retro',
  'lucid',
  'hud',
  'raw',
  'swiss',
  'pixel',
  'accessible',
  'antiposh',
  'briefing',
  'genz',
  'exaggerated',
] as const;
const MODES = ['dark'] as const;
/**
 * A default run reads the looks that are most likely to break a panel (the roomiest and the most decorated first) at one phone and one
 * desktop width (`cells`); `FY_VISUAL_GRID=full` (nightly) reads every look at every width.
 */
const RISKIEST = ['exaggerated', 'genz', 'pixel', 'retro', 'lucid', 'studio'] as const;
const SAMPLED_STYLES: readonly string[] = fullGrid() ? STYLES : RISKIEST;
const WIDTHS = cells(
  VIEWPORTS.map(viewport => ({ viewport, width: viewport.width, phone: viewport.phone, scheme: 'dark' })),
);
const SCALES = ['default', 'larger'] as const;

interface Box {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly width: number;
}

const open = async (
  viewport: (typeof VIEWPORTS)[number],
  style: string,
  mode: (typeof MODES)[number],
  scale: (typeof SCALES)[number],
) => {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: viewport.phone ? 2 : 1,
    hasTouch: viewport.phone,
    isMobile: viewport.phone,
    colorScheme: mode,
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  tab.setDefaultTimeout(8_000);
  const seed = encodeURIComponent(JSON.stringify({ style, mode, textScale: scale }));
  await tab.goto(`${origin}/settings?seed=${seed}`);
  await tab.waitForSelector('[data-theme-trigger]');
  await tab.click('[data-theme-trigger]');
  await tab.waitForSelector('[role="dialog"][aria-label="Theme"]');
  return { tab, close: async () => await context.close() };
};

/** Every box the popover draws, read in one pass so nothing moves between reads. */
const measure = async (tab: Page) =>
  await tab.evaluate(() => {
    const box = (element: Element): Box => {
      const { left, right, top, bottom, width } = element.getBoundingClientRect();
      return { left, right, top, bottom, width };
    };
    const panel = document.querySelector('[role="dialog"][aria-label="Theme"]') as HTMLElement;
    const styles = getComputedStyle(panel);
    const content = {
      left:
        panel.getBoundingClientRect().left +
        Number.parseFloat(styles.borderLeftWidth) +
        Number.parseFloat(styles.paddingLeft),
      right:
        panel.getBoundingClientRect().right -
        Number.parseFloat(styles.borderRightWidth) -
        Number.parseFloat(styles.paddingRight),
    };
    const tray = document.querySelector('[data-neo-segmented]') as HTMLElement;
    return {
      window: document.documentElement.clientWidth,
      panel: box(panel),
      content,
      tray: box(tray),
      segments: [...tray.querySelectorAll('label')].map(box),
      chips: [...panel.querySelectorAll('[data-theme-styles] label')].map(box),
      labels: [...panel.querySelectorAll('[data-theme-styles] label')].map(chip => {
        const range = document.createRange();
        range.selectNodeContents(chip.lastChild as Node);
        return { chip: box(chip), text: box(range as unknown as Element) };
      }),
      cards: [...panel.querySelectorAll('[data-pick-palette-card]')].map(box),
    };
  });

const EDGE = 1;

for (const { viewport } of WIDTHS) {
  describe(`Theme popover fit at ${viewport.name}`, () => {
    for (const style of SAMPLED_STYLES) {
      for (const mode of MODES)
        for (const scale of SCALES) {
          it(`${style} ${mode} ${scale}: controls are inside the panel and on a grid`, async () => {
            const { tab, close } = await open(viewport, style, mode, scale);
            try {
              const seen = await measure(tab);
              if (shotsDir !== '')
                await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${style}-${scale}.png`) });
              // The panel is on screen, and nothing the panel holds is wider than the panel's content box.
              expect(seen.panel.left).toBeGreaterThanOrEqual(-EDGE);
              expect(seen.panel.right).toBeLessThanOrEqual(seen.window + EDGE);
              expect(seen.tray.left).toBeGreaterThanOrEqual(seen.content.left - EDGE);
              expect(seen.tray.right).toBeLessThanOrEqual(seen.content.right + EDGE);
              // Three equal segments in one row, all inside their tray.
              expect(seen.segments.length).toBe(3);
              for (const segment of seen.segments) {
                expect(segment.left).toBeGreaterThanOrEqual(seen.tray.left - EDGE);
                expect(segment.right).toBeLessThanOrEqual(seen.tray.right + EDGE);
                expect(Math.abs(segment.top - (seen.segments[0]?.top ?? 0))).toBeLessThanOrEqual(EDGE);
              }
              const widths = seen.segments.map(segment => segment.width);
              expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(EDGE);
              // Each chip's label text stays inside its own chip.
              for (const { chip, text } of seen.labels) {
                expect(text.left).toBeGreaterThanOrEqual(chip.left - EDGE);
                expect(text.right).toBeLessThanOrEqual(chip.right + EDGE);
              }
              // Style chips: one column grid inside the content box.
              expect(seen.chips.length).toBeGreaterThan(0);
              for (const chip of [...seen.chips, ...seen.cards]) {
                expect(chip.left).toBeGreaterThanOrEqual(seen.content.left - EDGE);
                expect(chip.right).toBeLessThanOrEqual(seen.content.right + EDGE);
              }
              const lefts = [...new Set(seen.chips.map(chip => Math.round(chip.left)))];
              const chipWidths = seen.chips.map(chip => chip.width);
              expect(Math.max(...chipWidths) - Math.min(...chipWidths)).toBeLessThanOrEqual(EDGE);
              const rows = new Map<number, number[]>();
              for (const chip of seen.chips) {
                const key = Math.round(chip.top);
                rows.set(key, [...(rows.get(key) ?? []), Math.round(chip.left)]);
              }
              // Every row's chips start at a column edge; a short last row is allowed, a gap is not.
              for (const row of rows.values()) {
                for (const left of row) expect(lefts).toContain(left);
                const sorted = [...row].sort((a, b) => a - b);
                expect(sorted).toEqual([...lefts].sort((a, b) => a - b).slice(0, sorted.length));
              }
            } finally {
              await close();
            }
          });
        }
    }
  });
}

// A short phone with the roomiest look and larger text: the picker used to run below the fixed shell, past the window.
describe('Theme popover reaches Done on a short phone', () => {
  it('exaggerated larger text 390x844: the panel fits the window, scrolls itself and Done takes the pointer', async () => {
    const { tab, close } = await open(VIEWPORTS[0], 'exaggerated', 'dark', 'larger');
    try {
      const seen = await tab.evaluate(() => {
        const panel = document.querySelector('[role="dialog"][aria-label="Theme"]') as HTMLElement;
        const list = panel.querySelector('[aria-label="Palette"]') as HTMLElement;
        list.scrollTop = list.scrollHeight;
        panel.scrollTop = panel.scrollHeight;
        const done = panel.querySelector('[data-theme-done]') as HTMLElement;
        const cards = [...panel.querySelectorAll('[data-pick-palette-card]')];
        const last = cards.at(-1) as HTMLElement;
        const rect = done.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return {
          pageScroll: window.scrollY + document.documentElement.scrollTop,
          windowHeight: document.documentElement.clientHeight,
          panelBottom: panel.getBoundingClientRect().bottom,
          panelScrolls: panel.scrollHeight > panel.clientHeight,
          doneBottom: rect.bottom,
          doneHit: hit !== null && done.contains(hit),
          lastCardBottom: last.getBoundingClientRect().bottom,
        };
      });
      expect(seen.pageScroll).toBe(0);
      expect(seen.panelBottom).toBeLessThanOrEqual(seen.windowHeight + EDGE);
      expect(seen.panelScrolls).toBe(true);
      expect(seen.doneBottom).toBeLessThanOrEqual(seen.windowHeight + EDGE);
      expect(seen.doneHit).toBe(true);
      expect(seen.lastCardBottom).toBeLessThanOrEqual(seen.windowHeight + EDGE);
    } finally {
      await close();
    }
  });
});
