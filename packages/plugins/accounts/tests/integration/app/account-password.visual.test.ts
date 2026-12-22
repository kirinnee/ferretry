/**
 * MAKE A PASSWORD AND HISTORY ARE ROUND-SAFE AND FIT (W4-1a, docs/standards/theme). A real browser draws the REAL
 * panels (`fixtures/account-password-scene.tsx`) at a phone (390) and a desktop (1280), light and dark, in Studio,
 * Studio with every radius at its highest, and Gen Z, and asserts the round-safe rule and that the page never
 * scrolls sideways.
 *
 *   closed   the button and History: "10 kept, last changed …" and three uses, one with a very long host
 *   sheet    the sheet open, and the amber ask that comes with Make
 *   made     after Replace it: "New password made and saved (24 characters)" and the site-rule note
 *
 * Set `FY_ACCOUNT_PASSWORD_SHOTS_DIR` to keep `<look>-<viewport>-<scheme>-<state>.png` (they are not committed).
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
const shotsDir = process.env.FY_ACCOUNT_PASSWORD_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-account-password-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/account-password-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the account-password scene did not build (${code}):\n${stderr}\n${stdout}`);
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

/** Every radius token at the roundest a style can ask for: the highest rounding, whatever the style. */
const HIGHEST_ROUNDING = [
  '--radius-xs',
  '--radius-sm',
  '--radius-md',
  '--radius-lg',
  '--radius-control',
  '--radius-panel',
  '--radius-badge',
  '--radius-tab',
  '--radius-input',
];
/** The roundest look first: the default run samples phone-light and desktop-dark (FY_VISUAL_GRID=full: every cell). */
const LOOKS = [
  { name: 'studio-highest', style: 'studio', palette: 'studio', highest: true },
  { name: 'genz', style: 'genz', palette: 'vaporwave', highest: false },
  { name: 'studio', style: 'studio', palette: 'studio', highest: false },
] as const;
const VIEWPORTS = [
  { name: '390', width: 390, height: 844, phone: true },
  { name: '1280', width: 1_280, height: 900, phone: false },
] as const;

const GRID = LOOKS.flatMap(look =>
  VIEWPORTS.flatMap(viewport =>
    (['light', 'dark'] as const).map(scheme => ({ look, viewport, scheme, width: viewport.width })),
  ),
);

for (const { look, viewport, scheme } of cells(GRID, { sample: ['look'] }))
  describe(`the password sheet: ${look.name} ${viewport.name} ${scheme}`, () => {
    for (const state of ['closed', 'sheet', 'made'] as const)
      it.concurrent(state, async () => {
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
          await page.goto(`${origin}/?theme=${look.palette}-${scheme}`);
          await page.evaluate(
            ({ style, highest, tokens }) => {
              document.documentElement.setAttribute('data-style', style);
              if (highest)
                for (const token of tokens) document.documentElement.style.setProperty(token, 'var(--radius-round)');
            },
            { style: look.style, highest: look.highest, tokens: HIGHEST_ROUNDING },
          );
          await page.waitForSelector('[data-accounts-history-use]');
          await page.evaluate(async () => await document.fonts.ready);
          expect(await page.locator('[data-accounts-history-use]').count()).toBe(3);
          expect(await page.locator('[data-accounts-history-passwords]').textContent()).toContain(
            '10 kept, last changed',
          );
          if (state !== 'closed') {
            await page.locator('[data-accounts-generator-open]').click();
            await page.locator('[data-accounts-generator-make]').click();
            await page.waitForSelector('[data-accounts-generator-replace]');
            expect(await page.locator('[data-accounts-generator-replace]').textContent()).toBe(
              'Replace the current password? The old one stays in history.',
            );
          }
          if (state === 'made') {
            await page.locator('[data-accounts-generator-make]').click();
            await page.waitForSelector('[data-accounts-generator-made]');
            expect(await page.locator('[data-accounts-generator-made]').textContent()).toContain(
              'New password made and saved (24 characters).',
            );
          }
          await settled(page);
          if (shotsDir !== '')
            await page.screenshot({
              path: join(shotsDir, `${look.name}-${viewport.name}-${scheme}-${state}.png`),
              fullPage: true,
            });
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
  });
