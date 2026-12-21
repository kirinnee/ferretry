/**
 * THE PASSWORD-CHANGE CARD AND ITS PENDING STATE ARE ROUND-SAFE AND FIT A PHONE (W4-1b; docs/standards/theme). A real browser draws the
 * REAL card and the REAL account section at a phone (390) and a desktop (1280), light and dark, and asserts the geometric rule of
 * `round-safe.ts` and that the page never scrolls sideways. No state holds a password: the card says names and a host.
 *
 *   card        the Requests modal card: who asked, what a yes does, Not now and Change it
 *   unfinished  a change that did not finish: old password current, pending kept, Make it current / Forget it
 *   running     the machine is changing it now
 *   idle        nothing pending: how a change starts and where the site changes a password
 *
 * Set `FY_ROUND_SAFE_SHOTS_DIR` to keep `<viewport>-<scheme>-<state>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { describeRoundMisses, roundSafeMisses, sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_ROUND_SAFE_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-password-change-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/password-change-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the password-change scene did not build (${code}):\n${stderr}\n${stdout}`);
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
const STATES = [
  { name: 'card', yes: 1 },
  { name: 'unfinished', yes: 0 },
  { name: 'running', yes: 0 },
  { name: 'idle', yes: 0 },
] as const;

for (const viewport of VIEWPORTS) {
  for (const scheme of ['light', 'dark'] as const) {
    describe(`password-change: ${viewport.name} ${scheme}`, () => {
      for (const state of STATES) {
        it(state.name, async () => {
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
            await page.waitForSelector('[data-scene-ready]');
            await page.evaluate(async () => await document.fonts.ready);
            await page.waitForTimeout(300);
            if (shotsDir !== '')
              await page.screenshot({
                path: join(shotsDir, `${viewport.name}-${scheme}-${state.name}.png`),
                fullPage: true,
              });
            expect(await page.locator('[data-password-change-yes]').count()).toBe(state.yes);
            expect(await page.locator('input[type=password]').count(), 'no password box, ever').toBe(0);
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
