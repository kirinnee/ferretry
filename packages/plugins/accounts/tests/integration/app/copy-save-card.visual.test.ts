/**
 * THE SAVE-TO-ACCOUNT CARD IS ROUND-SAFE AND FITS A PHONE IN EVERY STATE (W2-4b; docs/standards/theme). A real browser draws the
 * REAL card (`fixtures/copy-save-scene.tsx`) at a phone (390) and a desktop (1280), light and dark, and asserts the geometric rule
 * of `round-safe.ts` and that the page never scrolls sideways. Pattern matched: 1Password's "Save in" picker (a labelled vault
 * picker above the item's name, one primary Save).
 *
 *   suggested  the ferret's account, the account picker, the field label, Save and Decline
 *   replaces   the picked account already holds that field: the amber replace line
 *   new        a new API key account: its name box shows
 *   bare       no account names (no `secrets.use`): no picker, the plain account line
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
  directory = await mkdtemp(join(tmpdir(), 'ferretry-copy-save-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/copy-save-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the copy-save scene did not build (${code}):\n${stderr}\n${stdout}`);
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
/** Each state: whether the picker, the new-name box and the replace line show. */
const STATES = [
  { name: 'suggested', picker: true, name_box: false, replaces: false },
  { name: 'replaces', picker: true, name_box: false, replaces: true },
  { name: 'new', picker: true, name_box: true, replaces: false },
  { name: 'bare', picker: false, name_box: false, replaces: false },
] as const;

for (const viewport of VIEWPORTS_RUN) {
  for (const scheme of valuesFor(viewport)) {
    describe(`copy-save card: ${viewport.name} ${scheme}`, () => {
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
            await page.waitForSelector('[data-copy-save-field]');
            await page.evaluate(async () => await document.fonts.ready);
            await settled(page);
            if (shotsDir !== '')
              await page.screenshot({
                path: join(shotsDir, `${viewport.name}-${scheme}-${state.name}.png`),
                fullPage: true,
              });
            expect(await page.locator('[data-copy-save-account] [role="combobox"]').count()).toBe(state.picker ? 1 : 0);
            expect(await page.locator('[data-copy-save-new-name]').count()).toBe(state.name_box ? 1 : 0);
            expect(await page.locator('[data-copy-save-replaces]').count()).toBe(state.replaces ? 1 : 0);
            expect(await page.locator('[data-copy-save-save]').count()).toBe(1);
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
