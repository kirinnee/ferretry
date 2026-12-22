/**
 * THE CODE CARD in a real browser over fake data (`fixtures/input-card-code-scene.tsx`): the number-pad box under one
 * line (site, account, ferret, time left), Paste and a folded Show page, at 390 and 1280, light and dark, with every
 * part inside its rounded box. Set `FY_INPUT_CARD_CODE_SHOTS_DIR` to keep `<viewport>-<scheme>.png`.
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
const shotsDir = process.env.FY_INPUT_CARD_CODE_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-input-card-code-'));
  const child = Bun.spawn(
    [
      process.execPath,
      sceneBuilder,
      '--out',
      directory,
      '--entry',
      resolve(packageRoot, 'fixtures/input-card-code-scene.tsx'),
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
/** Width x scheme: the default run samples phone-light and desktop-dark; `FY_VISUAL_GRID=full` runs every cell. */
const CELLS = cells(
  VIEWPORTS.flatMap(viewport => (['light', 'dark'] as const).map(scheme => ({ ...viewport, scheme }))),
);

for (const { scheme, ...viewport } of CELLS)
  describe(`code card: ${viewport.name} ${scheme}`, () => {
    it.concurrent('is the number pad under one line, with Paste and a folded Show page', async () => {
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
        await tab.goto(`${origin}/?theme=studio-${scheme}&style=studio`);
        await tab.waitForSelector('[data-scene-ready] [data-input-code-line]', { timeout: 15_000 });
        await tab.evaluate(async () => await document.fonts.ready);
        expect(await tab.locator('[data-input-code-line]').textContent()).toBe('example.test · GitHub work · deploy');
        expect(await tab.locator('[data-input-expiry]').textContent()).toBe('4m 12s left');
        expect(await tab.locator('[data-input-value]').getAttribute('inputmode')).toBe('numeric');
        expect(await tab.locator('[data-input-paste-code]').isVisible()).toBe(true);
        expect(await tab.locator('[data-input-show-page] button').textContent()).toBe('Show page');
        expect(await tab.locator('[data-input-shot]').count()).toBe(0);
        for (const selector of ['[data-input-value]', '[data-input-paste-code]', '[data-input-send]']) {
          const box = await tab.locator(selector).boundingBox();
          // A finger needs 44 px; a mouse gets the design's smaller control.
          expect(box?.height ?? 0, selector).toBeGreaterThanOrEqual(viewport.phone ? 44 : 30);
          expect((box?.x ?? 0) + (box?.width ?? 0), selector).toBeLessThanOrEqual(viewport.width);
        }
        expect(
          await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
        ).toBeLessThanOrEqual(0);
        if (shotsDir !== '')
          await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${scheme}.png`), fullPage: true });
        const misses = await roundSafeMisses(tab);
        expect(misses, `\n${describeRoundMisses(misses)}`).toEqual([]);
      } finally {
        await context.close();
      }
    });
  });
