/**
 * THE DEVICE-CODE CARD IS ROUND-SAFE AND FITS A PHONE IN EVERY STATE (W3-2; docs/standards/theme). A real browser draws the REAL
 * card (`fixtures/device-code-scene.tsx`) at a phone (390) and a desktop (1280), light and dark, and asserts the geometric rule of
 * `round-safe.ts` and that the page never scrolls sideways.
 *
 * EVERY terminal code is amber and no state has an open button (nothing read from a pane can be tied to a source a ferret does not
 * control): the code and the address are text the owner compares.
 *
 *   service   a service's own address and a proved program: the code, the address as text, the amber warning, NO button
 *   host      an address that is not the service's: amber warning, NO button
 *   unproved  the service's address but an unproved program: amber warning, NO button
 *   several   more than one code or address on the screen: amber warning, NO button
 *   finished  the program left the terminal: no warning, no "Not me"
 *
 * Set `FY_ROUND_SAFE_SHOTS_DIR` to keep `<viewport>-<scheme>-<state>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import {
  cells,
  describeRoundMisses,
  roundSafeMisses,
  sceneBuilder,
  settled,
  sharedChromium,
} from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_ROUND_SAFE_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-device-code-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/device-code-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the device-code scene did not build (${code}):\n${stderr}\n${stdout}`);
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
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [
  { name: '390', width: 390, height: 844, phone: true },
  { name: '1280', width: 1_280, height: 800, phone: false },
] as const;
/** The default run samples phone-light and desktop-dark; FY_VISUAL_GRID=full runs every width x scheme. */
const SAMPLED = cells(
  VIEWPORTS.flatMap(viewport =>
    (['light', 'dark'] as const).map(value => ({
      viewport,
      value,
      width: viewport.width,
      scheme: value === 'dark' ? 'dark' : 'light',
    })),
  ),
);
const VIEWPORTS_RUN = VIEWPORTS.filter(viewport => SAMPLED.some(cell => cell.viewport === viewport));
const valuesFor = (viewport: (typeof VIEWPORTS)[number]) =>
  SAMPLED.filter(cell => cell.viewport === viewport).map(cell => cell.value);
/** Each state: whether the warning shows. The open button never shows, and the address is always text. */
const STATES = [
  { name: 'service', warning: true },
  { name: 'host', warning: true },
  { name: 'unproved', warning: true },
  { name: 'several', warning: true },
  { name: 'finished', warning: false },
] as const;

for (const viewport of VIEWPORTS_RUN) {
  for (const scheme of valuesFor(viewport)) {
    describe(`device-code card: ${viewport.name} ${scheme}`, () => {
      for (const state of STATES) {
        it.concurrent(state.name, async () => {
          const context = await browser.newContext({
            viewport: { width: viewport.width, height: viewport.height },
            deviceScaleFactor: viewport.phone ? 2 : 1,
            hasTouch: viewport.phone,
            isMobile: viewport.phone,
            colorScheme: scheme,
            reducedMotion: 'reduce',
          });
          try {
            const origin = server?.url.origin ?? '';
            await context.route('**/*', async route =>
              new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
            );
            const page = await context.newPage();
            await page.goto(`${origin}/?theme=studio-${scheme}&state=${state.name}`);
            await page.waitForSelector('[data-device-code-value]');
            await page.evaluate(async () => await document.fonts.ready);
            await settled(page);
            if (shotsDir !== '')
              await page.screenshot({
                path: join(shotsDir, `${viewport.name}-${scheme}-${state.name}.png`),
                fullPage: true,
              });
            expect(await page.locator('[data-device-code-open]').count()).toBe(0);
            expect(await page.locator('a').count()).toBe(0);
            expect(await page.locator('[data-device-code-address]').count()).toBe(1);
            expect(await page.locator('[data-device-code-warning]').count()).toBe(state.warning ? 1 : 0);
            const misses = await roundSafeMisses(page);
            expect(misses, `\n${describeRoundMisses(misses)}`).toEqual([]);
            const overflow = await page.evaluate(
              () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
            );
            expect(overflow, 'the page never scrolls sideways').toBeLessThanOrEqual(0);
          } finally {
            await context.close();
          }
        });
      }
    });
  }
}
