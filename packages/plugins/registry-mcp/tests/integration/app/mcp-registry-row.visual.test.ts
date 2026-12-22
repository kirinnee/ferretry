/**
 * The MCP Registry row in a real browser over fake data (`fixtures/row-scene.tsx`): the real row and the stylesheet that
 * ships. Set `FY_ROW_SHOTS_DIR` to keep `row-<case>-<width>-<mode>-<rounding>.jpg` (390 and 1280, light and dark; Studio
 * rounding and Neumorphism, the highest).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cells, sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import type { Browser } from 'playwright-core';

setDefaultTimeout(60_000);
const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_ROW_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-mcp-row-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/row-scene.tsx'], {
    cwd: packageRoot,
    stderr: 'pipe',
    stdout: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the row scene did not build (${code}):\n${stderr}\n${stdout}`);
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
      if (path === '/') return new Response(page, { headers: { 'content-type': 'text/html' } });
      return new Response('not here', { status: 404 });
    },
  });
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const ROUNDING = { default: 'studio', highest: 'neumorphism' } as const;
const SIZES = [
  { name: '390', width: 390, height: 640, scale: 2 },
  { name: '1280', width: 1_280, height: 520, scale: 1 },
] as const;
/** The roundest rounding first: the default run samples phone-light and desktop-dark (FY_VISUAL_GRID=full: every cell). */
const CELLS = cells(
  SIZES.flatMap(size =>
    (['light', 'dark'] as const).flatMap(mode =>
      (['highest', 'default'] as const).map(rounding => ({ ...size, mode, rounding, style: ROUNDING[rounding] })),
    ),
  ),
  { sample: ['rounding', 'style'] },
);
const CASES = ['off', 'unavailable', 'reading', 'on', 'failed'] as const;
/** The row's own state: "unavailable" is the off row whose first look could not be read. */
const stateOf = (kind: (typeof CASES)[number]): string => (kind === 'unavailable' ? 'off' : kind);

describe('the MCP Registry row', () => {
  for (const kind of CASES)
    for (const { name, width, height, scale, mode, rounding, style } of CELLS)
      it.concurrent(`${kind} (${name}, ${mode}, ${rounding} rounding)`, async () => {
        const context = await browser.newContext({
          viewport: { width, height },
          colorScheme: mode,
          deviceScaleFactor: scale,
          hasTouch: width < 600,
          isMobile: width < 600,
          reducedMotion: 'reduce',
        });
        try {
          const origin = server?.url.origin ?? '';
          await context.route('**/*', async route =>
            new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
          );
          const tab = await context.newPage();
          const problems: string[] = [];
          tab.on('pageerror', error => problems.push(error.message));
          await tab.goto(`${origin}/?style=${style}&mode=${mode}&case=${kind}`);
          await tab.waitForSelector(`[data-add-list][data-state="${stateOf(kind)}"]`, { timeout: 20_000 });
          if (stateOf(kind) === 'off')
            await tab.waitForSelector(kind === 'off' ? '[data-will-install-item]' : '[data-will-install-unavailable]', {
              timeout: 20_000,
            });
          if (shotsDir !== '')
            await tab.screenshot({
              path: join(shotsDir, `row-${kind}-${name}-${mode}-${rounding}.jpg`),
              type: 'jpeg',
              quality: 70,
            });
          // Nothing runs off the page sideways, nothing threw, and the one action is a real button a thumb can hit.
          expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
          expect(problems).toEqual([]);
          const action = tab.locator(stateOf(kind) === 'off' ? '[data-add-list-add]' : '[data-add-list-remove]');
          const box = await action.boundingBox();
          expect(box?.height ?? 0).toBeGreaterThanOrEqual(width < 600 ? 32 : 24);
          if (stateOf(kind) === 'off') {
            // The will-install list and the Add button are both on screen, whole, before the person says yes.
            const line = await tab.locator('[data-will-install-line]').boundingBox();
            expect(await tab.locator('[data-will-install]').count()).toBe(1);
            // Real server names and the kind, or the plain unavailable sentence; the disclosure is there either way.
            expect(await tab.locator('[data-will-install-item]').count()).toBe(kind === 'off' ? 4 : 0);
            expect(await tab.locator('[data-will-install-unavailable]').count()).toBe(kind === 'off' ? 0 : 1);
            expect(line !== null && line.y + line.height <= height).toBe(true);
            expect(box !== null && box.y + box.height <= height).toBe(true);
          } else expect(await tab.locator('[data-will-install]').count()).toBe(0);
        } finally {
          await context.close();
        }
      });
});
