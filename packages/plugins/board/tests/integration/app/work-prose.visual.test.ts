/**
 * WORK TEXT IS DURIAN HYPERMEDIA, in a real browser: a task's spec (table, `&F4` reference, a `terminal` part and a
 * `fy-render` fence) and an agenda tab rewritten since it was read (with its two versions), at phone 390 and laptop 1440,
 * light and dark. Set `FY_BOARD_APP_SHOTS_DIR` to keep `<viewport>-<scheme>-<scene>.png`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

const packageRoot = import.meta.dir;
/** Conversation's package folder: Durian's stylesheet and the app's theme for it (a scene is not built by Vite, which makes them in the app). */
const conversationRoot = resolve(packageRoot, '../../../../conversation');
const hypermediaCss = async (): Promise<string> => {
  const root = dirname(createRequire(join(conversationRoot, 'package.json')).resolve('durian-hypermedia/package.json'));
  const { buildCss } = (await import(join(root, 'scripts/build-css.ts'))) as { buildCss: () => string };
  return `${buildCss()}\n${await readFile(join(conversationRoot, 'app/hypermedia/dh-theme.css'), 'utf8')}`;
};
const shotsDir = process.env.FY_BOARD_APP_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-work-prose-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/work-prose-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the Work prose scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}\n${await hypermediaCss()}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (path === '/') return new Response(page, { headers: { 'content-type': 'text/html' } });
      return new Response('not here', { status: 404 });
    },
  });
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [
  { name: 'phone', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 },
  { name: 'laptop', viewport: { width: 1_440, height: 900 }, deviceScaleFactor: 1 },
] as const;

const open = async (
  name: 'phone' | 'laptop',
  scheme: 'light' | 'dark',
  query: string,
): Promise<{ tab: Page; close: () => Promise<void> }> => {
  const viewport = VIEWPORTS.find(entry => entry.name === name) ?? VIEWPORTS[0];
  const context = await browser.newContext({
    viewport: viewport.viewport,
    colorScheme: scheme,
    deviceScaleFactor: viewport.deviceScaleFactor,
    hasTouch: name === 'phone',
    isMobile: name === 'phone',
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  await tab.goto(`${origin}/?theme=studio-${scheme}${query}`);
  return { tab, close: async () => await context.close() };
};

/** Nothing sticks out sideways: the page does not scroll horizontally. */
const fitsWidth = async (tab: Page): Promise<boolean> =>
  await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

describe('Work text drawn by Durian hypermedia', () => {
  for (const { name } of VIEWPORTS)
    for (const scheme of ['light', 'dark'] as const) {
      it(`draws a task spec with a table, a reference and a fence (${name}, ${scheme})`, async () => {
        const { tab, close } = await open(name, scheme, '&scene=task');
        try {
          await tab.waitForSelector('[data-work-document] .fy-hm table');
          const doc = tab.locator('[data-work-document]');
          expect(await doc.innerText()).toContain('Misses');
          // The terminal part draws; the fy-render fence stays code (this surface lends no door).
          expect(await doc.locator('[data-dh-part="terminal"]').count()).toBe(1);
          expect(await doc.locator('[data-dh-part="fy-render"] pre').count()).toBe(1);
          expect(await doc.locator('a[data-fy-reference]').count()).toBeGreaterThan(0);
          expect(await fitsWidth(tab)).toBe(true);
          await doc.scrollIntoViewIfNeeded();
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${name}-${scheme}-task-spec.png`) });
        } finally {
          await close();
        }
      }, 60_000);

      it(`draws an agenda tab rewritten since it was read, and its two versions (${name}, ${scheme})`, async () => {
        const { tab, close } = await open(name, scheme, '&scene=agenda&changed=1');
        try {
          await tab.waitForSelector('[data-work-changed]');
          await tab.getByRole('button', { name: 'Show changes' }).click();
          await tab.waitForSelector('[data-rendered-side="old"]');
          await tab.waitForSelector('[data-rendered-side="old"] .dh-doc');
          await tab.waitForSelector('[data-rendered-side="new"] .dh-doc table');
          expect(await fitsWidth(tab)).toBe(true);
          const sides = await tab.$$eval('[data-rendered-side]', items =>
            items.map(item => ({
              side: item.getAttribute('data-rendered-side'),
              top: item.getBoundingClientRect().top,
              left: item.getBoundingClientRect().left,
            })),
          );
          const newer = sides.find(entry => entry.side === 'new');
          const older = sides.find(entry => entry.side === 'old');
          // Phone: stacked, the new text first. Laptop: side by side, the old one on the left.
          if (name === 'phone') expect((newer?.top ?? 0) < (older?.top ?? 0)).toBe(true);
          else expect((older?.left ?? 0) < (newer?.left ?? 0)).toBe(true);
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${name}-${scheme}-agenda-changed.png`) });
        } finally {
          await close();
        }
      }, 60_000);
    }
});
