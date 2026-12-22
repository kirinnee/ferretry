/**
 * THE PASTE CARD THAT SAVES A KEY INTO A PROJECT (docs/secure-copy.md › Where a copy can go) in a real browser over fake
 * data (`fixtures/paste-scope-scene.tsx`): the "Into" row names the secret, its scope and whether it replaces one, with no
 * sideways scroll and every part inside its rounded box, at 390 and 1280, light and dark.
 * Set `FY_PASTE_SCOPE_SHOTS_DIR` to keep `<variant>-<viewport>-<scheme>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser } from 'playwright-core';
import {
  cells,
  describeRoundMisses,
  roundSafeMisses,
  sceneBuilder,
  sharedChromium,
} from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_PASTE_SCOPE_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-paste-scope-'));
  const child = Bun.spawn(
    [
      process.execPath,
      sceneBuilder,
      '--out',
      directory,
      '--entry',
      resolve(packageRoot, 'fixtures/paste-scope-scene.tsx'),
    ],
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

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 800, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;
const VARIANTS = [
  {
    name: 'new',
    query: '',
    into: 'the secret OPENAI_API_KEY in project shop (new)',
    allow: 'Save secret',
    limit: 'Only sent to platform.openai.com until you change it.',
  },
  {
    name: 'replace',
    query: '&replace=1',
    into: 'the secret OPENAI_API_KEY in project shop (replacing its value)',
    allow: 'Replace secret',
    limit: 'Only sent to platform.openai.com until you change it.',
  },
  {
    name: 'machine',
    query: '&scope=machine',
    into: 'the secret OPENAI_API_KEY on this machine (new)',
    allow: 'Save secret',
    limit: 'Only sent to platform.openai.com until you change it.',
  },
] as const;

// The default run samples phone-light and desktop-dark; `FY_VISUAL_GRID=full` runs every cell. Every state still runs.
const CELLS = cells(
  VIEWPORTS.flatMap(viewport => (['light', 'dark'] as const).map(scheme => ({ ...viewport, scheme }))),
);

for (const variant of VARIANTS)
  for (const { scheme, ...viewport } of CELLS)
    describe(`paste card into a project: ${variant.name} ${viewport.name} ${scheme}`, () => {
      it.concurrent('names the secret and its scope, scrolls nowhere and keeps every part inside its rounded box', async () => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          colorScheme: scheme,
          deviceScaleFactor: viewport.phone ? 2 : 1,
          hasTouch: viewport.phone,
          isMobile: viewport.phone,
          reducedMotion: 'reduce',
        });
        try {
          const origin = server?.url.origin ?? '';
          await context.route('**/*', async route =>
            new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
          );
          const tab = await context.newPage();
          await tab.goto(`${origin}/?theme=studio-${scheme}&style=studio${variant.query}`);
          await tab.waitForSelector('[data-scene-ready] [data-input-paste-to]', { timeout: 15_000 });
          await tab.evaluate(async () => await document.fonts.ready);
          expect((await tab.locator('[data-input-paste-to]').textContent())?.trim()).toBe(variant.into);
          expect((await tab.locator('[data-input-allow]').textContent())?.trim()).toBe(variant.allow);
          // The owner can change the name and the scope here; both are drawn, and the limit row says what the secret may reach.
          expect(await tab.locator('[data-input-place-name]').inputValue()).toBe('OPENAI_API_KEY');
          expect(await tab.locator('[data-input-place-scope] [role="radio"]').count()).toBe(3);
          expect((await tab.locator('[data-input-paste-limit]').textContent())?.trim()).toBe(variant.limit);
          expect(await tab.locator('[data-input-paste-from]').textContent()).toContain('platform.openai.com');
          expect(
            await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
          ).toBeLessThanOrEqual(0);
          if (shotsDir !== '')
            await tab.screenshot({
              path: join(shotsDir, `${variant.name}-${viewport.name}-${scheme}.png`),
              fullPage: true,
            });
          const misses = await roundSafeMisses(tab);
          expect(misses, `\n${describeRoundMisses(misses)}`).toEqual([]);
        } finally {
          await context.close();
        }
      });
    });
