/**
 * THE FERRET'S INFO › USAGE CARD, spend block, in a real browser over invented data (`fixtures/spend-scene.tsx`), at 390
 * (touch, the first-class size) and 1280, light and dark. It checks what a picture alone does not: nothing clips or
 * overflows sideways, every text is readable against what is behind it, every spend figure carries a `~`, and a missing number
 * says why instead of showing a zero. Set `FY_SPEND_SHOTS_DIR` to keep `<viewport>-<theme>-<scene>.png` (the card only).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);
const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_SPEND_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-usage-spend-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/spend-scene.tsx'], {
    cwd: packageRoot,
    stderr: 'pipe',
    stdout: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the spend scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html, body, #root { height: auto !important; overflow: visible !important; }</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(page, { headers: { 'content-type': 'text/html' } }),
  });
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 900, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;
const THEMES = ['light', 'dark'] as const;
type Viewport = (typeof VIEWPORTS)[number];

const open = async (scene: string, viewport: Viewport, theme: (typeof THEMES)[number]) => {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: viewport.phone ? 2 : 1,
    hasTouch: viewport.phone,
    isMobile: viewport.phone,
    colorScheme: theme,
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  await tab.goto(`${origin}/?scene=${scene}&theme=studio-${theme}`);
  await tab.waitForSelector('[data-info-usage="ready"] [data-info-row="Turns"]');
  // The spend block draws after its own read; wait for the heading or for the sentence that replaces it.
  await tab.waitForFunction(() => /Spend now · estimate/u.test(document.body.textContent ?? ''));
  return { context, tab };
};

/** Runs in the page: how the card clips, overflows or fails contrast, as short sentences. */
const problems = async (tab: Page): Promise<string[]> =>
  await tab.evaluate(() => {
    const found: string[] = [];
    const root = document.querySelector<HTMLElement>('[data-info-usage]');
    if (root === null) return ['the card is not on the page'];
    const bounds = root.getBoundingClientRect();
    if (document.documentElement.scrollWidth > document.documentElement.clientWidth)
      found.push(
        `the page scrolls sideways by ${String(document.documentElement.scrollWidth - document.documentElement.clientWidth)}px`,
      );
    const parse = (value: string): [number, number, number, number] => {
      const match = value.match(/rgba?\(([^)]+)\)/u);
      const parts = (match?.[1] ?? '0,0,0,0')
        .split(/[ ,/]+/u)
        .filter(Boolean)
        .map(Number);
      return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
    };
    const backdrop = (el: HTMLElement): [number, number, number] => {
      for (let node: HTMLElement | null = el; node !== null; node = node.parentElement) {
        const [r, g, b, a] = parse(getComputedStyle(node).backgroundColor);
        if (a >= 0.99) return [r, g, b];
      }
      return [255, 255, 255];
    };
    const luminance = ([r, g, b]: readonly number[]): number => {
      const lin = (c: number): number => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * lin(r ?? 0) + 0.7152 * lin(g ?? 0) + 0.0722 * lin(b ?? 0);
    };
    for (const el of root.querySelectorAll<HTMLElement>('*')) {
      const rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1 || getComputedStyle(el).display === 'none') continue;
      if (rect.right > bounds.right + 1 || rect.left < bounds.left - 1)
        found.push(`"${(el.textContent ?? '').trim().slice(0, 30)}" is outside the card`);
      const own = [...el.childNodes].some(
        node => node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim() !== '',
      );
      if (!own) continue;
      if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow !== 'visible')
        found.push(`"${(el.textContent ?? '').trim().slice(0, 30)}" is clipped`);
      const [r, g, b, a] = parse(getComputedStyle(el).color);
      const back = backdrop(el);
      const fore = [r, g, b].map((c, i) => c * a + (back[i] ?? 0) * (1 - a));
      const l1 = luminance(fore);
      const l2 = luminance(back);
      const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      if (ratio < 4.5) found.push(`"${(el.textContent ?? '').trim().slice(0, 30)}" has contrast ${ratio.toFixed(2)}`);
    }
    return found;
  });

const shoot = async (tab: Page, viewport: string, theme: string, name: string): Promise<void> => {
  if (shotsDir === '') return;
  await tab.waitForTimeout(250);
  await tab.locator('[data-info-usage]').screenshot({
    animations: 'disabled',
    path: join(shotsDir, `${viewport}-${theme}-${name}.png`),
  });
};

describe('the Info › Usage spend block in a browser', () => {
  for (const viewport of VIEWPORTS)
    for (const theme of THEMES) {
      it(`draws the rolling spend, the run so far and the pack, every figure marked an estimate (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open('pack', viewport, theme);
        try {
          expect(await problems(tab)).toEqual([]);
          const text = (await tab.textContent('[data-info-usage]')) ?? '';
          for (const part of [
            'Spend now · estimate',
            'Last hour',
            'Last day',
            'Last week',
            'Run so far',
            'With helpers',
          ])
            expect(text).toContain(part);
          const figures = await tab
            .locator('[data-info-row="Last day"] .mono, [data-info-row="Run so far"] .mono')
            .allTextContents();
          expect(figures.length).toBeGreaterThan(0);
          for (const figure of figures) expect(figure).toMatch(/^~\$/u);
          expect(text).toContain('~$18.45*');
          expect(text).toContain(
            '* a floor: some calls had no price, some sessions are not counted yet or only partly read, or a long session lost its oldest detail.',
          );
          expect(text).toContain('9 of 12 priced');
          await shoot(tab, viewport.name, theme, 'pack');
        } finally {
          await context.close();
        }
      });

      it(`says why there is no number for a ferret not read yet, and never draws a zero (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open('pending', viewport, theme);
        try {
          expect(await problems(tab)).toEqual([]);
          const text = (await tab.textContent('[data-info-usage]')) ?? '';
          expect(text).toContain('Not read yet');
          expect(text).not.toContain('Last hour');
          await shoot(tab, viewport.name, theme, 'pending');
        } finally {
          await context.close();
        }
      });

      it(`says there is no figure, with how many calls, when none could be priced (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open('unpriced', viewport, theme);
        try {
          expect(await problems(tab)).toEqual([]);
          const text = (await tab.textContent('[data-info-usage]')) ?? '';
          expect(text).toContain('no price for these 7 calls');
          expect(text).toContain('Unpriced: calls ran and none had a price in the catalog');
          expect(text).not.toContain('~$0');
          await shoot(tab, viewport.name, theme, 'unpriced');
        } finally {
          await context.close();
        }
      });

      it(`says there is no figure, never a zero, when its read paused before the first counted call (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open('partial-empty', viewport, theme);
        try {
          expect(await problems(tab)).toEqual([]);
          const text = (await tab.textContent('[data-info-usage]')) ?? '';
          expect(text).toContain('not counted yet');
          expect(text).toContain('Reading paused: the next transcript record is incomplete or too large.');
          expect(text).toContain('only partly read');
          expect(text).not.toContain('~$0');
          await shoot(tab, viewport.name, theme, 'partial-empty');
        } finally {
          await context.close();
        }
      });

      it(`marks what a partly read ferret counted so far as a floor, and says why (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open('partial-floor', viewport, theme);
        try {
          expect(await problems(tab)).toEqual([]);
          const text = (await tab.textContent('[data-info-usage]')) ?? '';
          expect(text).toContain('~$1.24*');
          expect(text).toContain('~$6.45*');
          expect(text).toContain('Read 40% of its transcript so far');
          expect(text).toContain('only partly read');
          await shoot(tab, viewport.name, theme, 'partial-floor');
        } finally {
          await context.close();
        }
      });

      it(`says the machine cannot give it when the daemon has no answer (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open('unavailable', viewport, theme);
        try {
          expect(await problems(tab)).toEqual([]);
          expect((await tab.textContent('[data-info-usage]')) ?? '').toContain('not available from this machine');
          await shoot(tab, viewport.name, theme, 'unavailable');
        } finally {
          await context.close();
        }
      });
    }
});
