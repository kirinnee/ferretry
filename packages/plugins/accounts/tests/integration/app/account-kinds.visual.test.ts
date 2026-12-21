/**
 * THE ACCOUNTS LIST AND KINDS ARE ROUND-SAFE AND FIT (W3-1 part 2, docs/standards/theme). A real browser draws the REAL panel
 * (`fixtures/account-kinds-scene.tsx`) at a phone (390) and a desktop (1280), light and dark, in the default look (Studio),
 * Studio with every radius at its highest, and Gen Z, and asserts the geometric rule of `round-safe.ts` and that the page
 * never scrolls sideways.
 *
 *   list          the default list: kind icons, a star, tags, the search and the filter chips
 *   archived      the Archived chip: the archived account, marked
 *   api-key       an API key's page: its sealed fields are dots only
 *   codes-replace the recovery-codes page after "Replace all…": the plain warning shows before anything is sent
 *   archived-page an archived account's page: no ferret switch, Unarchive offered
 *   ssh-key       an SSH key's page (W3-3b): the public key, a pinned and an unpinned server, and the host key the owner is asked to compare
 *
 * Set `FY_ACCOUNT_KINDS_SHOTS_DIR` to keep `<look>-<viewport>-<scheme>-<state>.png` (they are not committed).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { describeRoundMisses, roundSafeMisses, sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_ACCOUNT_KINDS_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-account-kinds-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/account-kinds-scene.tsx'],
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
      describe(`the accounts list and kinds: ${look.name} ${viewport.name} ${scheme}`, () => {
        for (const state of ['list', 'archived', 'api-key', 'codes-replace', 'archived-page', 'ssh-key'] as const)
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
              await page.goto(`${origin}/?theme=${look.palette}-${scheme}`);
              await page.evaluate(
                ({ style, highest, tokens }) => {
                  document.documentElement.setAttribute('data-style', style);
                  if (highest)
                    for (const token of tokens)
                      document.documentElement.style.setProperty(token, 'var(--radius-round)');
                },
                { style: look.style, highest: look.highest, tokens: HIGHEST_ROUNDING },
              );
              await page.waitForSelector('[data-accounts-row]');
              await page.evaluate(async () => await document.fonts.ready);
              const open = async (row: string) => await page.locator(`[data-accounts-row="${row}"] button`).click();
              if (state === 'list') {
                expect(await page.locator('[data-accounts-row]').count()).toBe(6);
                expect(await page.locator('[data-accounts-star]').count()).toBe(1);
              }
              if (state === 'archived' || state === 'archived-page')
                await page.locator('[data-context-chip="archived"]').click();
              if (state === 'archived') expect(await page.locator('[data-accounts-row]').count()).toBe(1);
              if (state === 'api-key') {
                await open('OPENAI');
                await page.waitForSelector('[data-accounts-kind-panel="api-key"]');
                expect(await page.locator('[data-accounts-hidden]').count()).toBeGreaterThan(0);
              }
              if (state === 'codes-replace') {
                await open('BACKUP');
                await page.locator('[data-accounts-codes-box]').fill('fresh-1111\nfresh-2222');
                await page.locator('[data-accounts-codes-replace]').click();
                expect(await page.locator('[data-accounts-replace-warning]').textContent()).toContain(
                  'forgets which ones you already used',
                );
              }
              if (state === 'ssh-key') {
                await open('DEPLOY');
                await page.waitForSelector('[data-accounts-ssh-panel="keyed"]');
                expect(await page.locator('[data-accounts-ssh-server]').count()).toBe(2);
                expect(await page.locator('[data-accounts-ssh-unpinned]').count()).toBe(1);
                await page.locator('[data-accounts-ssh-server="ss_00000002"] [data-accounts-ssh-look]').click();
                await page.waitForSelector('[data-accounts-ssh-seen]');
                expect(await page.locator('[data-accounts-ssh-pin]').count()).toBe(1);
              }
              if (state === 'archived-page') {
                await open('OLD');
                await page.waitForSelector('[data-accounts-archived-note]');
                expect(await page.locator('[data-accounts-switch]').count()).toBe(0);
              }
              await page.waitForTimeout(300);
              if (shotsDir !== '') {
                // The whole page in one frame: grow the viewport to it, so nothing below the fold is left unpainted.
                const tall = await page.evaluate(() => document.documentElement.scrollHeight);
                await page.setViewportSize({ width: viewport.width, height: Math.max(viewport.height, tall) });
                // Walk down the page once, so anything the browser paints lazily is painted before the frame.
                await page.evaluate(async () => {
                  for (let y = 0; y < document.documentElement.scrollHeight; y += 400) {
                    window.scrollTo(0, y);
                    await new Promise(resolve => setTimeout(resolve, 30));
                  }
                  window.scrollTo(0, 0);
                });
                await page.waitForTimeout(100);
              }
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
