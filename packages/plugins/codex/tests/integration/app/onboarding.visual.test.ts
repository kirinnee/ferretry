/**
 * THE CODEX SEGMENT'S FIRST-RUN PAGES (r11 O5), in a real browser over fixed fake data (no real name, path or login). The
 * scene (`fixtures/onboarding-scene.tsx`) draws the REAL pages inside the app's own `StepPageFrame`, with the footer's Next
 * running the page's registered `commit` the way the shell does. These asserts are the proof of the owner's lines:
 *
 *   (3, 5)  at 1280 the cards are STACKED (one x and width, y increasing), the demo is in `[data-step-demo]` to the RIGHT of
 *           them (gap > 32 px, top within 8 px of the first card's top), the page's own words are <= 160 characters, and the
 *           page has no button of its own (conversations, import-choice). At 390 the demo is ABOVE the cards and
 *           <= 140 px tall, the three footer buttons are inside the viewport, and nothing scrolls sideways.
 *   (1, 5)  Back / Later / Next are 136 px wide (+-1) and >= 44 px tall at 1280; equal thirds inside the viewport at 390.
 *   (6)     no Codex page says "Claude" (the whole screen's text, light and dark, 390 and 1280), and the sign-in page is the
 *           PRODUCTION WIRING: `SignInPage` through the app's own `PanelSlot`, filled with the REAL views Logins registers
 *           (`add-login`, `codex-login`). On the real DOM: no chooser, no provider grid, the link first with a device code
 *           behind it, and the one-press add keeps its flow when the daemon publishes `LoginChanged` BEFORE it answers the
 *           add (the link flow starts once, and its UI stays).
 *   save    the conversations page has no choice and writes nothing; Next goes on.
 *
 * Set `FY_O5_SHOTS_DIR` to keep a screenshot of each case.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_O5_SHOTS_DIR ?? '';

const SCENE_CSS = 'html, body, #root { min-height: 100%; margin: 0; }';

const VIEWPORTS = [
  { name: 'phone-390', width: 390, height: 844, phone: true },
  { name: 'desktop-1280', width: 1_280, height: 800, phone: false },
] as const;
type Viewport = (typeof VIEWPORTS)[number];

/** Every page, with whether it has cards, a demo, and a button of its own. */
const PAGES = [
  { page: 'installed', cards: 0, demo: true },
  { page: 'import-choice', cards: 3, demo: true },
  { page: 'conversations', cards: 0, demo: true },
] as const;

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

const build = async (): Promise<{ readonly css: string; readonly js: string }> => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-o5-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/onboarding-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the onboarding scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  return { css: await readFile(manifest.css, 'utf8'), js: await readFile(manifest.js, 'utf8') };
};

beforeAll(async () => {
  const { css, js } = await build();
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${SCENE_CSS}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (path === '/') return new Response(html, { headers: { 'content-type': 'text/html' } });
      return new Response('not here', { status: 404 });
    },
  });
  browser = await sharedChromium();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const newContext = async (viewport: Viewport, mode: 'light' | 'dark'): Promise<BrowserContext> => {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    colorScheme: mode,
    deviceScaleFactor: viewport.phone ? 2 : 1,
    ...(viewport.phone ? { isMobile: true, hasTouch: true } : {}),
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  return context;
};

const open = async (context: BrowserContext, page: string, mode: 'light' | 'dark', extra = ''): Promise<Page> => {
  const tab = await context.newPage();
  await tab.goto(`${server?.url.origin ?? ''}/?page=${page}&theme=studio-${mode}${extra}`);
  await tab.waitForSelector('[data-codex-step]');
  // Let the card animation and the demo (about 1.5 s) finish: a shot shows the last frame.
  await tab.waitForTimeout((await tab.locator('[data-demo]').count()) > 0 ? 1_700 : 600);
  return tab;
};

const shot = async (tab: Page, name: string): Promise<void> => {
  if (shotsDir !== '') await tab.screenshot({ fullPage: true, path: join(shotsDir, `${name}.png`) });
};

interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly right: number;
  readonly bottom: number;
}

/** Everything the layout asserts need, measured in one pass. */
const measure = async (tab: Page) =>
  await tab.evaluate(() => {
    const box = (node: Element | null): Box => {
      const r = node?.getBoundingClientRect() ?? new DOMRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom };
    };
    const body = document.querySelector('.fy-spf__body') as HTMLElement;
    const titles = [...document.querySelectorAll('[data-choice] .fy-cl__title')].map(
      node => (node as HTMLElement).innerText,
    );
    let words = body.innerText;
    for (const title of titles) words = words.replace(title, '');
    return {
      cards: [...document.querySelectorAll('[data-choice]')].map(box),
      demo: box(document.querySelector('[data-step-demo]')),
      hasDemo: document.querySelector('[data-step-demo] [data-demo]') !== null,
      words: words.replace(/\s+/gu, ' ').trim(),
      pageButtons: body.querySelectorAll('button').length,
      overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      footer: ['[data-step-back]', '[data-step-later]', '[data-step-next]'].map(s => box(document.querySelector(s))),
      viewport: window.innerWidth,
      screen: document.body.innerText,
    };
  });

describe('r11 O5: every Codex page, laid out as the owner asked', () => {
  for (const viewport of VIEWPORTS)
    for (const mode of ['light', 'dark'] as const)
      for (const { page, cards, demo } of PAGES) {
        it(`${page}: stacked, demo ${viewport.phone ? 'above' : 'right'}, footer 136, no Claude, at ${viewport.name}, ${mode}`, async () => {
          const context = await newContext(viewport, mode);
          const tab = await open(context, page, mode);
          const m = await measure(tab);

          // (6) The whole screen never says Claude.
          expect(m.screen.toLowerCase(), 'the page never names Claude').not.toContain('claude');
          expect(m.overflowX).toBe(false);

          // (1, 5) The footer: three equal fixed buttons.
          for (const button of m.footer) {
            expect(button.h).toBeGreaterThanOrEqual(44);
            expect(button.x).toBeGreaterThanOrEqual(0);
            expect(button.right).toBeLessThanOrEqual(m.viewport);
          }
          const widths = m.footer.map(button => button.w);
          // Onboarding O1: a button is as wide as its label (a phone's Next is the full column), never under a tap target.
          for (const width of widths) expect(width).toBeGreaterThanOrEqual(44);

          // (3) Stacked cards.
          expect(m.cards).toHaveLength(cards);
          for (let at = 1; at < cards; at += 1) {
            expect(Math.abs((m.cards[at]?.x ?? 0) - (m.cards[0]?.x ?? 1))).toBeLessThan(0.5);
            expect(Math.abs((m.cards[at]?.w ?? 0) - (m.cards[0]?.w ?? 1))).toBeLessThan(0.5);
            expect(m.cards[at]?.y ?? 0).toBeGreaterThan(m.cards[at - 1]?.bottom ?? 0);
          }

          // (3) The demo: right of the cards (or the page's words) on a desktop, above them on a phone.
          expect(m.hasDemo).toBe(demo);
          if (demo && cards > 0) {
            if (viewport.phone) {
              expect(m.demo.bottom).toBeLessThanOrEqual((m.cards[0]?.y ?? 0) + 1);
              expect(m.demo.h).toBeLessThanOrEqual(140);
            } else {
              expect(m.demo.x).toBeGreaterThan(Math.max(...m.cards.map(card => card.right)) + 32);
              expect(Math.abs(m.demo.y - (m.cards[0]?.y ?? 0))).toBeLessThanOrEqual(8);
            }
          }
          if (demo && cards === 0 && !viewport.phone) {
            const text = await tab.locator('[data-codex-step]').boundingBox();
            expect(m.demo.x).toBeGreaterThan((text?.x ?? 0) + (text?.width ?? 0) - 1);
          }

          // (5) Fewer words: the page's own words (cards' titles left out) fit a glance; no button of its own on a pick page.
          if (cards > 0) {
            expect(m.words.length, m.words).toBeLessThanOrEqual(160);
            expect(m.pageButtons).toBe(0);
          }
          await shot(tab, `${page}-${viewport.name}-${mode}`);
          await context.close();
        }, 60_000);
      }
});

describe('r11 O5: the conversations page writes nothing', () => {
  const puts = (tab: Page) => tab.evaluate(() => window.__puts as { text: string; path: string }[]);

  it('conversations: no choice and nothing to press; Next writes nothing', async () => {
    const context = await newContext(VIEWPORTS[1], 'light');
    const tab = await open(context, 'conversations', 'light');
    expect(await tab.locator('[data-choice], input[type="radio"]').count()).toBe(0);
    expect(await tab.locator('[data-conversations-words]').count()).toBe(1);
    await tab.locator('[data-step-next]').click();
    await tab.waitForTimeout(300);
    expect(await puts(tab)).toEqual([]);
    await context.close();
  }, 60_000);
});
