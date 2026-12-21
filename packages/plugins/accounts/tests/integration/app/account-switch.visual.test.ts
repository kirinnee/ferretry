/**
 * THE ACCOUNT SWITCH IS ROUND-SAFE AND FITS (W1-10, docs/standards/theme). A real browser draws the REAL panel
 * (`fixtures/account-switch-scene.tsx`) at a phone (390) and a desktop (1280), light and dark, in the default look (Studio),
 * Studio with every radius at its highest, and Gen Z, and asserts the geometric rule of `round-safe.ts` and that the page
 * never scrolls sideways.
 *
 *   ask-first  the default: three rows, Ask first ticked
 *   auto       Use automatically as the daemon reads it once the account's rule is in force (W1-12): ticked. Turning it on
 *              is stage -> one passkey -> commit, which needs the shell's prompt and is proved in the unit panel test
 *   paused     the account's rule is paused (W1-12): the row reads Ask first and one line says why
 *   codes      the account keeps a code seed: the red one-factor line shows and "codes made here" is ticked beside Use automatically
 *   refused    a refused write (a cancelled passkey): the old row stays ticked and one fixed sentence says so
 *
 * Set `FY_ACCOUNT_SWITCH_SHOTS_DIR` to keep `<look>-<viewport>-<scheme>-<state>.png` (they are not committed).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { describeRoundMisses, roundSafeMisses, sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_ACCOUNT_SWITCH_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-account-switch-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/account-switch-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the account-switch scene did not build (${code}):\n${stderr}\n${stdout}`);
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
const LOOKS = [
  { name: 'studio', style: 'studio', palette: 'studio', highest: false },
  { name: 'studio-highest', style: 'studio', palette: 'studio', highest: true },
  { name: 'genz', style: 'genz', palette: 'vaporwave', highest: false },
] as const;
const VIEWPORTS = [
  { name: '390', width: 390, height: 844, phone: true },
  { name: '1280', width: 1_280, height: 900, phone: false },
] as const;

for (const look of LOOKS)
  for (const viewport of VIEWPORTS)
    for (const scheme of ['light', 'dark'] as const)
      describe(`the account switch: ${look.name} ${viewport.name} ${scheme}`, () => {
        for (const state of ['ask-first', 'auto', 'paused', 'refused', 'codes'] as const)
          it(state, async () => {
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
              const query =
                { refused: '&refuse=1', auto: '&start=auto', paused: '&paused=1', codes: '&seeds=1' }[
                  state as string
                ] ?? '';
              await page.goto(`${origin}/?theme=${look.palette}-${scheme}${query}`);
              await page.evaluate(
                ({ style, highest, tokens }) => {
                  document.documentElement.setAttribute('data-style', style);
                  if (highest)
                    for (const token of tokens)
                      document.documentElement.style.setProperty(token, 'var(--radius-round)');
                },
                { style: look.style, highest: look.highest, tokens: HIGHEST_ROUNDING },
              );
              await page.waitForSelector('[data-choice]');
              await page.evaluate(async () => await document.fonts.ready);
              expect(await page.locator('[data-choice]').count()).toBe(3);
              const rowOf = (id: 'auto' | 'ask-first' | 'never') => page.locator(`[data-choice="${id}"]`);
              expect(
                await rowOf(state === 'auto' ? 'auto' : 'ask-first')
                  .locator('input')
                  .isChecked(),
              ).toBe(true);
              if (state === 'refused') {
                await rowOf('never').click();
                await page.waitForTimeout(150);
              }
              if (state === 'codes') {
                expect(await page.locator('[data-accounts-one-factor]').textContent()).toBe(
                  'Codes are made here: one factor.',
                );
                await page.locator('[data-accounts-codes-here-box]').click();
                await page.waitForTimeout(150);
                expect(await page.locator('[data-accounts-codes-here-box]').isChecked()).toBe(true);
              }
              if (state === 'paused')
                expect(await page.locator('[data-accounts-switch-paused]').textContent()).toContain('Paused');
              if (state === 'refused') {
                expect(await page.locator('[data-accounts-switch-failure]').textContent()).toBe(
                  'Could not change that. Nothing changed.',
                );
                expect(await rowOf('ask-first').locator('input').isChecked()).toBe(true);
              }
              await page.waitForTimeout(300);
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
