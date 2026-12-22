/**
 * P3: THE HOME MACHINE SETTINGS, THE OVERLAYS AND THE PLUGIN LAYOUT in a real browser over fake data
 * (`fixtures/home-hooks-scene.tsx`): 390 and 1280, light and dark. Computed geometry:
 *   - nothing on any scene scrolls sideways;
 *   - Settings: the home-machine row and the layout switch fit the column, every control is a 44 px touch target on a phone;
 *   - overlays: each box is inside the window, never wider than the window less its margin, and stays in its own corner;
 *   - layout: the bar with "Use normal layout" sits above the plugin's area, is a 44 px target on a phone, and the plugin's
 *     views share the width on a desktop and stack on a phone; the fallback line says why and keeps the normal page.
 * Set `FY_HOME_HOOKS_SHOTS_DIR` to keep `<scene>-<variant>.jpg` (small enough to carry in a log) (fake data only).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { cells, sceneBuilder, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_HOME_HOOKS_SHOTS_DIR ?? '';
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-home-hooks-'));
  const child = Bun.spawn(
    [
      process.execPath,
      sceneBuilder,
      '--out',
      directory,
      '--entry',
      resolve(packageRoot, 'fixtures/home-hooks-scene.tsx'),
    ],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the home hooks scene did not build (${code}):\n${stderr}\n${stdout}`);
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

interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly right: number;
  readonly bottom: number;
}

const open = async (variant: Variant, scene: string) => {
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
  if (shotsDir !== '')
    await tab.screenshot({ path: join(shotsDir, `${scene}-${variant.name}.jpg`), type: 'jpeg', quality: 60 });
  return { tab, close: async () => await context.close() };
};

const boxes = async (tab: Page, selector: string): Promise<Box[]> =>
  await tab.evaluate(sel => {
    return Array.from(document.querySelectorAll(sel)).map(element => {
      const r = element.getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom };
    });
  }, selector);

const sideways = (tab: Page): Promise<number> =>
  tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

describe('P3 visible parts', () => {
  for (const variant of cells(VARIANTS)) {
    for (const scene of ['settings', 'settings-one', 'overlays', 'layout', 'fallback']) {
      it(`${variant.name} ${scene}: nothing scrolls sideways`, async () => {
        const { tab, close } = await open(variant, scene);
        try {
          expect(await sideways(tab)).toBeLessThanOrEqual(0);
        } finally {
          await close();
        }
      });
    }

    it(`${variant.name}: Settings controls fit the column and are touch targets on a phone`, async () => {
      const { tab, close } = await open(variant, 'settings');
      try {
        const [column] = await boxes(tab, '[data-case]');
        const controls = await boxes(tab, '[data-case] [data-select-box], [data-case] [role="switch"]');
        expect(controls.length, 'the machine list and the layout switch').toBe(2);
        for (const control of controls) {
          expect(control.right, 'inside the column').toBeLessThanOrEqual((column?.right ?? 0) + 1);
          if (variant.phone) expect(control.h, 'a 44 px target').toBeGreaterThanOrEqual(43.5);
        }
        // Four machines with long names are ONE button, never a column of wrapped buttons.
        const [list] = await boxes(tab, '[data-case] [data-select-box]');
        expect(list?.h, 'the machine list stays one line high').toBeLessThanOrEqual(60);
        expect(await tab.textContent('[data-case]')).toContain('None chosen');
      } finally {
        await close();
      }
    });

    it(`${variant.name}: each overlay is inside the window, in its own corner, and only three are drawn`, async () => {
      const { tab, close } = await open(variant, 'overlays');
      try {
        const overlays = await boxes(tab, '[data-plugin-overlay]');
        expect(overlays).toHaveLength(3);
        for (const box of overlays) {
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.y).toBeGreaterThanOrEqual(0);
          expect(box.right).toBeLessThanOrEqual(variant.width + 0.5);
          expect(box.bottom).toBeLessThanOrEqual(variant.height + 0.5);
        }
        const corners = await tab.$$eval('[data-plugin-overlay]', els => els.map(el => el.getAttribute('data-corner')));
        const [topRight, bottomRight, bottomLeft] = overlays;
        expect(corners).toEqual(['top-right', 'bottom-right', 'bottom-left']);
        expect(topRight && topRight.right > variant.width - 24).toBe(true);
        // Bottom boxes stand above the strip kept free for a ferret's message box, and top boxes below the top strip.
        expect(bottomRight && bottomRight.bottom).toBeLessThanOrEqual(variant.height - 192 + 0.5);
        expect(bottomRight && bottomRight.bottom).toBeGreaterThan(variant.height - 192 - 24);
        expect(topRight && topRight.y).toBeGreaterThanOrEqual(56 - 0.5);
        expect(bottomLeft && bottomLeft.x < 24).toBe(true);
        // The biggest asked box is clamped to the window on a phone, so it never covers the page edge to edge unclamped.
        expect(bottomRight && bottomRight.w).toBeLessThanOrEqual(Math.min(480, variant.width - 16) + 0.5);
      } finally {
        await close();
      }
    });

    it(`${variant.name}: the layout bar sits above the plugin's area; views share a desktop row and stack on a phone`, async () => {
      const { tab, close } = await open(variant, 'layout');
      try {
        const [bar] = await boxes(tab, '[data-plugin-layout-bar]');
        const [button] = await boxes(tab, '[data-use-normal-layout]');
        const [main, side] = await boxes(tab, '[data-leaf]');
        if (bar === undefined || button === undefined || main === undefined || side === undefined)
          throw new Error('layout parts are missing');
        expect(button.bottom, 'the bar is above the plugin area').toBeLessThanOrEqual(main.y + 1);
        if (variant.phone) {
          expect(button.h, 'a 44 px target').toBeGreaterThanOrEqual(43.5);
          expect(side.y, 'phone: stacked').toBeGreaterThan(main.bottom - 1);
        } else {
          expect(Math.abs(side.y - main.y), 'desktop: one row').toBeLessThanOrEqual(1);
          expect(main.w, 'weight 2 : 1').toBeGreaterThan(side.w * 1.5);
        }
        expect(await tab.$('[data-normal]'), 'the normal page is not drawn under a layout').toBeNull();
      } finally {
        await close();
      }
    });

    it(`${variant.name}: a layout the home machine no longer offers falls back with the reason and the normal page`, async () => {
      const { tab, close } = await open(variant, 'fallback');
      try {
        const text = (await tab.textContent('[data-case]')) ?? '';
        expect(text).toContain('offers no layout right now');
        expect(text).toContain('The normal page.');
        expect(await tab.textContent('[data-use-normal-layout]')).toBe('Turn off plugin layout');
        const [button] = await boxes(tab, '[data-use-normal-layout]');
        if (variant.phone) expect(button?.h).toBeGreaterThanOrEqual(43.5);
      } finally {
        await close();
      }
    });
  }
});
