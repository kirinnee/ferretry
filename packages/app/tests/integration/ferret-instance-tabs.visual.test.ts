/**
 * T6: THE SHELL'S INSTANCE TABS in a real browser over fake data (`fixtures/instance-tabs-scene.tsx`), 390 and 1280, light and
 * dark: running, in-use and ended tabs share one thin row that scrolls inside itself (the page never scrolls sideways); ✕ is
 * a 24 px box on a phone (owner, 19 Dec: small tabs, never under WCAG 2.5.8); a click on ✕ removes the tab; the phone's grid shows two cards to a row inside the screen, each
 * with its own ✕, and it closes a tab without leaving the grid.
 *
 * Set `FY_INSTANCE_TABS_SHOTS_DIR` to keep `<variant>-<case>.png` (fake data only).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, settled, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_INSTANCE_TABS_SHOTS_DIR ?? '';
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-instance-tabs-'));
  const child = Bun.spawn(
    [
      process.execPath,
      sceneBuilder,
      '--out',
      directory,
      '--entry',
      resolve(packageRoot, 'fixtures/instance-tabs-scene.tsx'),
    ],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the instance tabs scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(page, { headers: { 'content-type': 'text/html' } }),
  });
  browser = await sharedChromium();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VARIANTS = [
  { name: '1280-light', width: 1_280, height: 800, phone: false, scheme: 'light' },
  { name: '1280-dark', width: 1_280, height: 800, phone: false, scheme: 'dark' },
  { name: '390-light', width: 390, height: 844, phone: true, scheme: 'light' },
  { name: '390-dark', width: 390, height: 844, phone: true, scheme: 'dark' },
] as const;
type Variant = (typeof VARIANTS)[number];

const open = async (variant: Variant, scene = 'row') => {
  const context = await browser.newContext({
    viewport: { width: variant.width, height: variant.height },
    colorScheme: variant.scheme,
    hasTouch: variant.phone,
    isMobile: variant.phone,
    deviceScaleFactor: variant.phone ? 2 : 1,
  });
  const tab = await context.newPage();
  await tab.goto(`${server?.url.origin ?? ''}/?theme=studio-${variant.scheme}&scene=${scene}`);
  await tab.waitForSelector('[data-case]');
  await tab.evaluate(async () => await document.fonts.ready);
  return { tab, close: async () => await context.close() };
};
const shot = async (tab: Page, variant: Variant, name: string): Promise<void> => {
  if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${variant.name}-${name}.png`) });
};

describe('T6 instance tabs', () => {
  for (const variant of VARIANTS) {
    it(`${variant.name}: one thin row, scrolls inside itself, never the page; ended and in-use are visible`, async () => {
      const { tab, close } = await open(variant);
      try {
        const facts = await tab.evaluate(() => ({
          pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
          rowHeight: (document.querySelector('[data-side-tab-row]') as HTMLElement).getBoundingClientRect().height,
          ended: document.querySelector('[data-tab-status="ended"]')?.getAttribute('data-status-word') ?? '',
          inUse: document.querySelectorAll('[data-tab-status="working"]').length,
          pills: document.querySelectorAll('[data-instance-pill]').length,
        }));
        expect(facts.pageOverflow, 'no sideways page scroll').toBeLessThanOrEqual(0);
        expect(facts.rowHeight, 'a thin row: the 24px target floor and its 1px rule').toBeLessThanOrEqual(26);
        expect(facts.ended).toBe('Ended');
        expect(facts.inUse).toBe(1);
        expect(facts.pills).toBe(6);
        await shot(tab, variant, 'row');
      } finally {
        await close();
      }
    });
    it(`${variant.name}: ✕ ${variant.phone ? 'keeps a 24 px box and ' : ''}removes the tab`, async () => {
      const { tab, close } = await open(variant);
      try {
        const x = tab.locator('[data-close-instance="terminals.processes:a"]');
        await x.scrollIntoViewIfNeeded();
        const box = await x.boundingBox();
        expect(box).not.toBeNull();
        if (variant.phone) expect(Math.min(box?.width ?? 0, box?.height ?? 0)).toBeGreaterThanOrEqual(23.5);
        await x.click();
        await tab.waitForFunction(
          () => document.querySelector('[data-instance-pill="terminals.processes:a"]') === null,
        );
        expect(await tab.locator('[data-instance-pill]').count()).toBe(5);
      } finally {
        await close();
      }
    });
  }
  for (const variant of VARIANTS)
    it(`${variant.name}: T8 pages and files: who opened a page and "in use" show, same-named files say their folder, nothing overflows`, async () => {
      const { tab, close } = await open(variant, 'pages-files');
      try {
        const facts = await tab.evaluate(() => ({
          pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
          labels: Array.from(document.querySelectorAll('[data-instance-pill]')).map(pill => ({
            key: pill.getAttribute('data-instance-pill'),
            text: pill.textContent ?? '',
          })),
          inUse: Array.from(document.querySelectorAll('[data-tab-status="working"]')).map(mark =>
            mark.closest('[data-instance-pill]')?.getAttribute('data-instance-pill'),
          ),
        }));
        expect(facts.pageOverflow, 'no sideways page scroll').toBeLessThanOrEqual(0);
        expect(facts.labels).toHaveLength(6);
        const text = (key: string) => facts.labels.find(label => label.key === key)?.text ?? '';
        expect(text('ferrets.files:src/index.ts')).toContain('src/index.ts');
        expect(text('ferrets.files:test/index.ts')).toContain('test/index.ts');
        expect(facts.inUse).toEqual(['browsers.browser:a']);
        await shot(tab, variant, 'pages-files');
      } finally {
        await close();
      }
    });

  for (const variant of VARIANTS.filter(candidate => candidate.phone)) {
    it(`${variant.name}: the grid is two cards to a row inside the screen and ✕ closes a card`, async () => {
      const { tab, close } = await open(variant);
      try {
        await tab.locator('[data-instance-grid-open]').click();
        await tab.waitForSelector('[data-instance-grid]');
        const cards = await tab.evaluate(() =>
          Array.from(document.querySelectorAll('[data-instance-card]')).map(card => {
            const r = card.getBoundingClientRect();
            return { x: r.left, y: r.top, w: r.width, right: r.right };
          }),
        );
        expect(cards).toHaveLength(6);
        expect(cards[0]?.y).toBe(cards[1]?.y);
        expect(cards[2]?.y).toBeGreaterThan(cards[0]?.y ?? 0);
        for (const card of cards) {
          expect(card.x).toBeGreaterThanOrEqual(0);
          expect(card.right).toBeLessThanOrEqual(variant.width);
        }
        expect(Math.abs((cards[0]?.w ?? 0) - (cards[1]?.w ?? 1))).toBeLessThanOrEqual(1);
        await settled(tab, { loading: true });
        const closeBox = await tab.locator('[data-grid-close="terminals.processes:a"]').boundingBox();
        expect(
          Math.min(closeBox?.width ?? 0, closeBox?.height ?? 0),
          'grid ✕ is a 44 px target',
        ).toBeGreaterThanOrEqual(43.5);
        await shot(tab, variant, 'grid');
        await tab.locator('[data-grid-close="terminals.processes:a"]').click();
        await tab.waitForFunction(
          () => document.querySelector('[data-instance-card="terminals.processes:a"]') === null,
        );
        expect(await tab.locator('[data-instance-card]').count()).toBe(5);
        await tab.locator('[data-instance-card="terminals.terminals:b"] button').first().click();
        await tab.waitForFunction(() => document.querySelector('[data-instance-grid]') === null);
        expect(await tab.getByText('Active: terminals.terminals:b').count()).toBe(1);
      } finally {
        await close();
      }
    });
  }
});
