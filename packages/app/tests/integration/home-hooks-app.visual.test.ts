/**
 * P3 IN THE REAL APP SHELL, in a real browser, over fake data (`fixtures/home-hooks-app-scene.tsx`): two paired machines,
 * the REAL drawer, machine picker, Settings entry and "Use normal layout", and a HOSTILE plugin on machine "ws" that asks
 * for an overlay in every corner at 100 000 x 100 000 px and for a layout. 390 and 1280, light and dark.
 *
 *   - however large it asks, an overlay is clamped, drawn only inside the main page area (never over the drawer, the
 *     machine picker, the Settings entry or the top strip), and carries the app's own line (the plugin's name first, then "from plugin" when there is room) and Hide;
 *   - every protected control answers a real tap (hit-tested at its centre, then clicked): the machine picker opens its
 *     menu, the Settings entry goes to Settings (where no overlay is drawn), "Use normal layout" puts the normal page back;
 *   - ONLY the home machine adds an overlay or a layout: with "lap" as home, "ws" (whose plugin asks) adds neither; and
 *     switching the machine on screen changes neither what is drawn nor who may draw it.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { cells, sceneBuilder, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_HOME_HOOKS_APP_SHOTS_DIR ?? '';
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-home-hooks-app-'));
  const child = Bun.spawn(
    [
      process.execPath,
      sceneBuilder,
      '--out',
      directory,
      '--entry',
      resolve(packageRoot, 'fixtures/home-hooks-app-scene.tsx'),
    ],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the home hooks app scene did not build (${code}):\n${stderr}\n${stdout}`);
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
      // The hostile plugin's frames have nowhere to start: the app's own geometry is what is measured.
      if (path.endsWith('.html') && path !== '/') return new Response('not found', { status: 404 });
      return new Response(page, { headers: { 'content-type': 'text/html' } });
    },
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

const open = async (variant: Variant, scene: string, settle: string) => {
  const context = await browser.newContext({
    viewport: { width: variant.width, height: variant.height },
    colorScheme: variant.scheme,
    hasTouch: variant.phone,
    isMobile: variant.phone,
    deviceScaleFactor: variant.phone ? 2 : 1,
  });
  const tab = await context.newPage();
  // From the very first paint: was a "this layout cannot be shown" notice ever drawn?
  await tab.addInitScript(() => {
    const seen = { notice: false };
    Reflect.set(window, '__layoutSeen', seen);
    new MutationObserver(() => {
      if (document.querySelector('[data-plugin-layout-notice]') !== null) seen.notice = true;
    }).observe(document, { childList: true, subtree: true });
  });
  await tab.goto(`${server?.url.origin ?? ''}/?theme=studio-${variant.scheme}&scene=${scene}`);
  await tab.waitForSelector(settle, { timeout: 30_000 });
  await tab.evaluate(async () => await document.fonts.ready);
  if (shotsDir !== '')
    await tab.screenshot({ path: join(shotsDir, `app-${scene}-${variant.name}.jpg`), type: 'jpeg', quality: 60 });
  return { tab, close: async () => await context.close() };
};

const boxes = async (tab: Page, selector: string): Promise<Box[]> =>
  await tab.evaluate(sel => {
    return Array.from(document.querySelectorAll(sel)).map(element => {
      const r = element.getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom };
    });
  }, selector);

/** Whether a real tap at the centre of `selector` would land on that control (or something inside it). */
const tapLandsOn = (tab: Page, selector: string): Promise<boolean> =>
  tab.evaluate(sel => {
    const target = Array.from(document.querySelectorAll(sel)).find(element => {
      const r = element.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    if (target === undefined) return false;
    const r = target.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return hit !== null && (hit === target || target.contains(hit));
  }, selector);

/** The phone keeps the machine picker and the places in its drawer: open it first. */
async function openMenuIfPhone(tab: Page, variant: Variant): Promise<void> {
  if (!variant.phone) return;
  await tab.click('button[aria-label="Menu"]');
  await tab.waitForSelector('[data-daemon-picker]', { timeout: 10_000 });
}

const SETTINGS = 'a[href$="/settings"]';

describe('P3 in the real shell: a hostile plugin cannot cover the app', () => {
  for (const variant of cells(VARIANTS)) {
    it(`${variant.name}: overlays are clamped, confined to the main area, attributed, and every protected control answers a tap`, async () => {
      const { tab, close } = await open(variant, 'overlays', '[data-plugin-overlay]');
      try {
        const overlays = await boxes(tab, '[data-plugin-overlay]');
        expect(overlays, 'the app caps them at three whatever is asked').toHaveLength(3);
        const [main] = await boxes(tab, '[data-slot="main"]');
        if (main === undefined) throw new Error('no main area');
        const strip = 3.5 * 16;
        for (const box of overlays) {
          expect(box.x, 'inside the main area (left)').toBeGreaterThanOrEqual(main.x - 1);
          expect(box.right, 'inside the main area (right)').toBeLessThanOrEqual(main.right + 1);
          expect(box.y, 'inside the main area (top)').toBeGreaterThanOrEqual(main.y - 1);
          expect(box.bottom, 'above the strip kept for the message box').toBeLessThanOrEqual(main.bottom - 192 + 1);
          expect(box.w, 'a box asked for 100 000 px is clamped').toBeLessThanOrEqual(480 + 1);
          expect(box.h, 'and so is its height (frame + the app line)').toBeLessThanOrEqual(360 + 44 + 4);
        }
        for (const [index, one] of overlays.entries())
          for (const other of overlays.slice(index + 1))
            expect(
              one.right <= other.x || other.right <= one.x || one.bottom <= other.y || other.bottom <= one.y,
              "no two overlay boxes touch, so none can sit over another one's app line or Hide button",
            ).toBe(true);
        const corners = await tab.$$eval('[data-plugin-overlay]', els => els.map(el => el.getAttribute('data-corner')));
        for (const [index, box] of overlays.entries())
          if (corners[index]?.startsWith('top'))
            expect(box.y, 'the top strip is never covered').toBeGreaterThanOrEqual(main.y + strip - 1);
        const lines = await tab.$$eval('[data-overlay-attribution]', els => els.map(el => el.textContent ?? ''));
        expect(lines).toHaveLength(3);
        for (const line of lines) expect(line).toContain('evil');
        // The plugin's name is what is shown and is never the part that is cut off.
        const cut = await tab.$$eval('[data-overlay-plugin]', els => els.map(el => el.scrollWidth > el.clientWidth));
        expect(cut, 'no overlay name is truncated').toEqual([false, false, false]);

        await openMenuIfPhone(tab, variant);
        expect(await tapLandsOn(tab, '[data-daemon-picker]'), 'the machine picker is not covered').toBe(true);
        expect(await tapLandsOn(tab, SETTINGS), 'the Settings entry is not covered').toBe(true);
        await tab.click('[data-daemon-picker]');
        await tab.waitForSelector('[role="menu"]', { timeout: 10_000 });
        expect(await tab.textContent('[role="menu"]')).toContain('Home Linux');
        await tab.keyboard.press('Escape');
        await tab.click(`${SETTINGS} >> visible=true`);
        await tab.waitForFunction(() => window.location.pathname.endsWith('/settings'), undefined, { timeout: 10_000 });
        expect(await tab.$('[data-plugin-overlay]'), 'no overlay is drawn on Settings').toBeNull();
      } finally {
        await close();
      }
    });

    it(`${variant.name}: Hide removes an overlay for the session, and it is a real touch target`, async () => {
      const { tab, close } = await open(variant, 'overlays', '[data-plugin-overlay]');
      try {
        const hides = await boxes(tab, '[data-overlay-hide]');
        if (variant.phone) for (const hide of hides) expect(hide.h).toBeGreaterThanOrEqual(43.5);
        await tab.click('[data-overlay-hide] >> nth=0');
        expect(await tab.$$('[data-plugin-overlay]')).toHaveLength(2);
      } finally {
        await close();
      }
    });

    it(`${variant.name}: the layout draws the machine on screen's views, "Use normal layout" answers a tap, and a machine switch changes nothing`, async () => {
      const { tab, close } = await open(variant, 'layout', '[data-plugin-layout]');
      try {
        expect(await tab.$$('[data-plugin-layout-sample]')).toHaveLength(2);
        // A cold start (the machine had not answered when the page first drew) never showed the fallback notice.
        const seen = await tab.evaluate(() => Reflect.get(window, '__layoutSeen') as { notice: boolean });
        expect(seen.notice).toBe(false);
        expect(await tapLandsOn(tab, '[data-use-normal-layout]'), 'the normal-layout control is not covered').toBe(
          true,
        );
        const overlaysBefore = (await tab.$$('[data-plugin-overlay]')).length;
        // Switch the machine on screen: the home machine is still "ws", so the layout and the overlays stay as they were.
        await openMenuIfPhone(tab, variant);
        await tab.click('[data-daemon-picker]');
        await tab.click('[role="menuitem"]:has-text("Home Linux")');
        await tab.waitForFunction(() => window.location.pathname.startsWith('/d/lap'), undefined, { timeout: 10_000 });
        if (variant.phone) await tab.keyboard.press('Escape');
        await tab.waitForSelector('[data-plugin-layout]', { timeout: 10_000 });
        expect((await tab.$$('[data-plugin-overlay]')).length, 'a switch changes no overlay').toBe(overlaysBefore);
        expect(await tab.$$('[data-plugin-layout-sample]')).toHaveLength(2);
        await tab.click('[data-use-normal-layout]');
        await tab.waitForSelector('[data-plugin-layout]', { state: 'detached', timeout: 10_000 });
      } finally {
        await close();
      }
    });

    it(`${variant.name}: a machine that is not home adds neither an overlay nor a layout`, async () => {
      const { tab, close } = await open(variant, 'lap-home', '[data-slot="main"]');
      try {
        // "ws" is on screen and its plugin asks for both, but "lap" is home.
        await tab.waitForFunction(() => document.querySelector('[data-plugin-layout-notice]') !== null, undefined, {
          timeout: 15_000,
        });
        expect(await tab.$('[data-plugin-overlay]')).toBeNull();
        expect(await tab.$('[data-plugin-layout]')).toBeNull();
        expect(await tab.textContent('[data-plugin-layout-notice]')).toContain('offers no layout right now');
      } finally {
        await close();
      }
    });
  }
});
