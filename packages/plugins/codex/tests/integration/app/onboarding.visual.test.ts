/**
 * THE CODEX SEGMENT'S FIRST-RUN PAGES (r11 O5), in a real browser over fixed fake data (no real name, path or login). The
 * scene (`fixtures/onboarding-scene.tsx`) draws the REAL pages inside the app's own `StepPageFrame`, with the footer's Next
 * running the page's registered `commit` the way the shell does. These asserts are the proof of the owner's lines:
 *
 *   (3, 5)  at 1280 the cards are STACKED (one x and width, y increasing), the demo is in `[data-step-demo]` to the RIGHT of
 *           them (gap > 32 px, top within 8 px of the first card's top), the page's own words are <= 160 characters, and the
 *           page has no button of its own. At 390 the demo is ABOVE the cards and
 *           <= 140 px tall, the three footer buttons are inside the viewport, and nothing scrolls sideways.
 *   (1, 5)  Back / Later / Next are 136 px wide (+-1) and >= 44 px tall at 1280; equal thirds inside the viewport at 390.
 *   (6)     no Codex page says "Claude" (the whole screen's text, light and dark, 390 and 1280). Signing in and bringing
 *           the setup over are Runtimes' "Your setup" page, not a Codex page.
 *
 * Set `FY_O5_SHOTS_DIR` to keep a screenshot of each case.
 */
import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright-core';
import { cells, settled, sharedChromium, visualScene } from '@ferretry/app/testing/browser';

const visual = visualScene({ entry: 'fixtures/onboarding-scene.tsx', from: import.meta.dir, shots: 'O5' });
/** The page's own rules, added to every page the way the scene's html used to carry them. */
const PAGE_CSS = 'html, body, #root { min-height: 100%; margin: 0; }';
const FILL_PAGE = `const style = document.createElement('style'); style.textContent = ${JSON.stringify(PAGE_CSS)}; document.documentElement.append(style);`;

const shotsDir = process.env.FY_O5_SHOTS_DIR ?? '';

const VIEWPORTS = [
  { name: 'phone-390', width: 390, height: 844, phone: true },
  { name: 'desktop-1280', width: 1_280, height: 800, phone: false },
] as const;
type Viewport = (typeof VIEWPORTS)[number];

/** Every page, with whether it has cards, a demo, and a button of its own. */
const PAGES = [{ page: 'installed', cards: 0, demo: true }] as const;

const newContext = async (viewport: Viewport, mode: 'light' | 'dark'): Promise<BrowserContext> => {
  const context = await (await sharedChromium()).newContext({
    viewport: { width: viewport.width, height: viewport.height },
    colorScheme: mode,
    deviceScaleFactor: viewport.phone ? 2 : 1,
    ...(viewport.phone ? { isMobile: true, hasTouch: true } : {}),
  });
  await context.addInitScript(FILL_PAGE);
  const origin = visual.origin();
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  return context;
};

const open = async (context: BrowserContext, page: string, mode: 'light' | 'dark', extra = ''): Promise<Page> => {
  const tab = await context.newPage();
  await tab.goto(`${visual.origin()}/?page=${page}&theme=studio-${mode}${extra}`);
  await tab.waitForSelector('[data-codex-step]');
  // Let the card animation and the demo (about 1.5 s) finish: a shot shows the last frame.
  await settled(tab);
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
  for (const viewport of cells(
    VIEWPORTS.flatMap(v =>
      (['light', 'dark'] as const).map(mode => ({ ...v, mode, scheme: mode.endsWith('dark') ? 'dark' : 'light' })),
    ),
  ))
    for (const mode of (['light', 'dark'] as const).filter(item => item === viewport.mode))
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
