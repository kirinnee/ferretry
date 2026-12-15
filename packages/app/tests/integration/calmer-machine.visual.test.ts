/**
 * THE CALMER MACHINE PAGE, in a real browser, on a phone and a desktop, over a fake machine (`fixtures/calmer-machine-scene.tsx`).
 *
 * The owner's words about the page on a fresh install: "this is just WAY too much". Four rules, each proved on screen:
 *
 *   1. mid-setup the page shows ONLY the setup rail (no banner, no Connection, no name card);
 *   2. Connection is ONE line, and its detail opens behind one tap;
 *   3. at most ONE banner shows at a time;
 *   4. a refusal is one short sentence and its one action (proved in the unit tests; the pictures show it).
 *
 * Set `FY_CALMER_MACHINE_SHOTS_DIR` to keep `<viewport>-<state>.png`. Set `FY_CALMER_BEFORE=1` to take the pictures
 * without asserting the rules (the same scene, run against the code before the change). No real pairing code is shown.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(30_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_CALMER_MACHINE_SHOTS_DIR ?? '';
const before = process.env.FY_CALMER_BEFORE === '1';
const HOME = `/d/fy_daemon_${'a'.repeat(43)}`;

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-calmer-machine-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/calmer-machine-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the scene did not build (${code}):\n${stderr}\n${stdout}`);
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
  { name: '1280', width: 1_280, height: 800, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;

const BANNERS =
  '[data-passkey-bar], [data-passkey-nudge], [data-notifications-off], [data-name-machine], [data-new-device]';

const open = async (viewport: (typeof VIEWPORTS)[number], state: 'fresh' | 'ready') => {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    colorScheme: 'light',
    deviceScaleFactor: viewport.phone ? 2 : 1,
    hasTouch: viewport.phone,
    isMobile: viewport.phone,
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab: Page = await context.newPage();
  await tab.goto(`${origin}${HOME}?theme=studio-light&state=${state}`);
  await tab.locator('.fy-slot:visible, .fy-page h1:visible').first().waitFor({ timeout: 15_000 });
  // Let every panel's reads come back and settle.
  await tab.waitForTimeout(1_500);
  return { tab, close: async () => await context.close() };
};

const shot = async (tab: Page, viewport: (typeof VIEWPORTS)[number], name: string): Promise<void> => {
  if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${name}.png`), fullPage: true });
};

const noSidewaysScroll = async (tab: Page): Promise<void> => {
  const overflow = await tab.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, 'no sideways scroll').toBeLessThanOrEqual(0);
};

describe('the machine page is calm', () => {
  for (const viewport of VIEWPORTS) {
    it(`a fresh install mid-setup shows only the setup rail (${viewport.name})`, async () => {
      const { tab, close } = await open(viewport, 'fresh');
      try {
        await shot(tab, viewport, 'fresh-setup');
        await noSidewaysScroll(tab);
        if (before) return;
        expect(await tab.locator('[data-first-run-stepper="open"]').count()).toBe(1);
        // Nothing but the rail is on the page: no banner, no name card, no Connection, no other panel.
        expect(await tab.locator(BANNERS).count()).toBe(0);
        expect(await tab.locator('[data-active-carrier]').count()).toBe(0);
        expect(await tab.locator('[data-slot="daemon.status"] .fy-panel').count()).toBe(1);
      } finally {
        await close();
      }
    });

    it(`skipping setup brings back the page with ONE banner at a time and Connection on one line (${viewport.name})`, async () => {
      const { tab, close } = await open(viewport, 'fresh');
      try {
        if (before) {
          await close();
          return;
        }
        // A DOM click: the rail's living background keeps the element "unstable" for Playwright's own click.
        await tab.evaluate(() => (document.querySelector('[data-first-run-stepper-skip]') as HTMLElement).click());
        await tab.waitForSelector('[data-active-carrier]', { timeout: 15_000 });
        await tab.waitForTimeout(1_000);
        await shot(tab, viewport, 'fresh-skipped');
        await noSidewaysScroll(tab);
        expect(await tab.locator('[data-first-run-stepper]').count()).toBe(0);
        expect(await tab.locator(BANNERS).count()).toBeLessThanOrEqual(1);
        // Connection is one line with a Details tap; the explanation is behind it.
        const toggle = tab.locator('[data-connection-details-toggle]');
        expect(await toggle.getAttribute('aria-expanded')).toBe('false');
        expect(await tab.locator('[data-connection-details]').isVisible()).toBe(false);
        await toggle.click();
        expect(await tab.locator('[data-connection-details]').isVisible()).toBe(true);
        expect(await tab.locator('[data-self-hosting-note]').isVisible()).toBe(true);
      } finally {
        await close();
      }
    });

    it(`a set-up machine shows at most ONE banner, and Connection on one line (${viewport.name})`, async () => {
      const { tab, close } = await open(viewport, 'ready');
      try {
        await shot(tab, viewport, 'ready');
        await noSidewaysScroll(tab);
        if (before) return;
        expect(await tab.locator(BANNERS).count()).toBeLessThanOrEqual(1);
        expect(await tab.locator('[data-first-run-stepper="open"]').count()).toBe(0);
        expect(await tab.locator('[data-connection-details]').isVisible()).toBe(false);
      } finally {
        await close();
      }
    });
  }
});
