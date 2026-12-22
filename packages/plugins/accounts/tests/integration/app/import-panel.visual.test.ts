/**
 * THE IMPORT PANEL IS ROUND-SAFE AND FITS (W4-2, docs/standards/theme). A real browser draws the REAL panel
 * (`fixtures/import-panel-scene.tsx`) at a phone (390) and a desktop (1280), light and dark, in the default look (Studio),
 * Studio with every radius at its highest, and Gen Z: first its door (Import logins), then the file chooser, then the
 * preview with its ticks, a duplicate and a row that cannot be saved. It asserts the geometric rule of `round-safe.ts`,
 * that every tick is a 44px touch target and that the page never scrolls sideways.
 *
 * Set `FY_IMPORT_PANEL_SHOTS_DIR` to keep `<look>-<viewport>-<scheme>-<state>.png` (they are not committed).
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
const shotsDir = process.env.FY_IMPORT_PANEL_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-import-panel-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/import-panel-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the import-panel scene did not build (${code}):\n${stderr}\n${stdout}`);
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

for (const look of LOOKS)
  for (const viewport of VIEWPORTS_RUN)
    for (const scheme of valuesFor(viewport))
      describe(`the import panel: ${look.name} ${viewport.name} ${scheme}`, () => {
        for (const state of ['door', 'chooser', 'preview', 'resumed'] as const)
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
                    for (const token of tokens)
                      document.documentElement.style.setProperty(token, 'var(--radius-round)');
                },
                { style: look.style, highest: look.highest, tokens: HIGHEST_ROUNDING },
              );
              await page.waitForSelector('[data-accounts-import-open]');
              await page.evaluate(async () => await document.fonts.ready);
              if (state !== 'door') await page.locator('[data-accounts-import-open]').click();
              if (state === 'preview' || state === 'resumed') {
                if (state === 'resumed') await page.locator('[data-accounts-import-resume]').click();
                else
                  await page.locator('[data-accounts-import-file]').setInputFiles({
                    name: 'export.csv',
                    mimeType: 'text/csv',
                    buffer: Buffer.from('Title,Url,Username,Password\nx,y.example,u,pw-synthetic-1'),
                  });
                await page.waitForSelector('[data-accounts-import-rows]');
                expect(await page.locator('[data-accounts-import-tick]').count()).toBe(4);
                await page.locator('[data-accounts-import-seeds]').click();
                expect(await page.locator('[data-accounts-import-summary]').textContent()).toBe(
                  'Save 2 logins, includes 1 code seed',
                );
                for (const box of await page.locator('[data-accounts-import-tick]:not([disabled])').all()) {
                  const label = (await box.locator('xpath=ancestor::label').boundingBox())?.height ?? 0;
                  expect(label, 'a row is a touch target').toBeGreaterThanOrEqual(44);
                }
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
