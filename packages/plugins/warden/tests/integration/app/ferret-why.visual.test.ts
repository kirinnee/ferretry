/**
 * "WHY A FERRET IS WHERE IT IS" as plain status TEXT (no chip; the status word's own size and colour) in a real browser over fake data (`fixtures/ferret-why-scene.tsx`, the real components), at
 * 1280 and 390 wide, light and dark (Surfaces S4), inside the app's REAL `ferret.toolbar` CSS: "Stopped by you", "Finished",
 * "Stopped by the Warden: <why>", and the ladder steps "Checking", "Nudged" and "Interrupted" each read in full beside the
 * status word. At 1280 they sit inside the viewport; at 390 the toolbar is one nowrap row that scrolls sideways, EXCEPT for a
 * ferret the Warden stopped: its reason takes its own line under the status, wraps to at most 2 lines and ends inside the
 * screen with NO swipe, so the reason is never hidden. The page itself never scrolls sideways.
 *
 * Set `FY_FERRET_WHY_SHOTS_DIR` to keep `<case>-<viewport>-<scheme>.png`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm as removeTree } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readCssWithImports, themeStylesDir } from '@ferretry/app/testing';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import type { Browser } from 'playwright-core';

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_FERRET_WHY_SHOTS_DIR ?? '';

let browser: Browser;
let built = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  built = await mkdtemp(join(tmpdir(), 'ferretry-ferret-why-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', built, '--entry', 'fixtures/ferret-why-scene.tsx'],
    {
      cwd: packageRoot,
      stderr: 'pipe',
      stdout: 'pipe',
    },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the ferret why scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = `${await readFile(manifest.css, 'utf8')}\n${readCssWithImports(join(themeStylesDir, 'shell.css'))}`;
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
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (built !== '') await removeTree(built, { force: true, recursive: true });
});

const VARIANTS = [
  { name: '1280', width: 1_280, height: 240, phone: false },
  { name: '390', width: 390, height: 240, phone: true },
] as const;

const CASES = [
  { id: 'by-you', words: 'Stopped by you' },
  { id: 'by-warden', words: 'Stopped by the Warden: no answer after a nudge and an interrupt' },
  { id: 'self-finished', words: 'Finished' },
  { id: 'checking', words: 'Checking' },
  { id: 'nudged', words: 'Nudged' },
  { id: 'interrupted', words: 'Interrupted' },
] as const;

describe('The ferret toolbar says why', () => {
  for (const variant of VARIANTS)
    for (const scheme of ['light', 'dark'] as const)
      for (const scene of CASES)
        it(`reads "${scene.id}" in full, inside the screen (${variant.name}, ${scheme})`, async () => {
          const context = await browser.newContext({
            viewport: { width: variant.width, height: variant.height },
            colorScheme: scheme,
            deviceScaleFactor: variant.phone ? 2 : 1,
            hasTouch: variant.phone,
            isMobile: variant.phone,
          });
          const origin = server?.url.origin ?? '';
          await context.route('**/*', async route =>
            new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
          );
          const page = await context.newPage();
          try {
            await page.goto(`${origin}/?theme=studio-${scheme}&case=${scene.id}`);
            await page.waitForSelector('[data-warden-why]');
            // A "Checking" spinner is a real animation behind the app's one 300 ms wait gate (invisible, space held, then faded
            // in): wait until it is drawn, so a shot shows the spinner and not the held gap.
            await page.waitForFunction(() =>
              [...document.querySelectorAll('.fy-wait-gate')].every(
                gate => Number.parseFloat(getComputedStyle(gate).opacity) === 1,
              ),
            );
            const read = await page.evaluate(() => {
              const chip = document.querySelector('[data-warden-why]') as HTMLElement;
              const toolbar = document.querySelector('[data-slot="ferret.toolbar"]') as HTMLElement;
              const root = document.documentElement;
              const first = chip.getBoundingClientRect();
              const needsSwipe = toolbar.scrollWidth > toolbar.clientWidth;
              toolbar.scrollLeft = toolbar.scrollWidth;
              const end = chip.getBoundingClientRect();
              toolbar.scrollLeft = 0;
              const lineHeight = Number.parseFloat(getComputedStyle(chip).lineHeight);
              const standIn = document.querySelector('[data-stand-in="status"]') as HTMLElement;
              const status = standIn.getBoundingClientRect();
              const mine = getComputedStyle(chip);
              const theirs = getComputedStyle(standIn);
              return {
                text: chip.textContent?.trim() ?? '',
                left: first.left,
                right: first.right,
                endRight: end.right,
                lines: Math.round(first.height / lineHeight),
                top: first.top,
                statusBottom: status.bottom,
                toolbarHeight: toolbar.getBoundingClientRect().height,
                clipped: chip.scrollWidth > chip.clientWidth,
                chip: chip.querySelector('.kt-badge, [data-tone]') !== null,
                sameType:
                  mine.fontSize === theirs.fontSize &&
                  mine.fontFamily === theirs.fontFamily &&
                  mine.fontWeight === theirs.fontWeight,
                sameInk: mine.color === theirs.color,
                wraps: getComputedStyle(toolbar).flexWrap,
                needsSwipe,
                spinner: chip.querySelector('[data-spinner]') !== null,
                scrollsSideways: root.scrollWidth > root.clientWidth,
              };
            });
            expect(read.text).toBe(scene.words);
            expect(read.chip, 'plain text: no Badge or chip inside it').toBe(false);
            expect(read.sameType, "the status word's own size, family and weight").toBe(true);
            expect(read.sameInk, "the status word's own colour").toBe(true);
            expect(read.left, 'inside the screen on the left').toBeGreaterThanOrEqual(0);
            expect(read.scrollsSideways, 'the page itself never scrolls sideways').toBe(false);
            expect(read.spinner, 'only "Checking" carries a spinner').toBe(scene.id === 'checking');
            if (variant.phone) {
              expect(read.clipped, 'no text is cut off inside the chip').toBe(false);
              if (scene.id === 'by-warden') {
                // The Warden's reason is the point: below 768px it takes its own line under the status, wraps (at most 2
                // lines) and is whole on screen with the toolbar NOT scrolled and nothing to swipe to.
                expect(read.wraps, 'the toolbar wraps so the reason has its own line').toBe('wrap');
                expect(read.top, 'under the status, not beside it').toBeGreaterThanOrEqual(read.statusBottom);
                expect(read.needsSwipe, 'nothing of the reason is a swipe away').toBe(false);
                expect(read.right, 'the whole reason is on screen').toBeLessThanOrEqual(variant.width);
                expect(read.lines, 'at most two lines').toBeLessThanOrEqual(2);
              } else {
                // Every other chip is short: it stays in the ONE nowrap row (one line tall) that scrolls sideways.
                expect(read.wraps).toBe('nowrap');
                expect(read.lines, 'one line').toBe(1);
                expect(read.endRight, 'the end is on screen at most a swipe away').toBeLessThanOrEqual(variant.width);
              }
            } else {
              expect(read.right, 'inside the screen on the right').toBeLessThanOrEqual(variant.width);
              expect(read.needsSwipe, 'a desktop toolbar wraps and never scrolls').toBe(false);
            }
            if (shotsDir !== '')
              await page.screenshot({ path: join(shotsDir, `${scene.id}-${variant.name}-${scheme}.png`) });
          } finally {
            await context.close();
          }
        }, 60_000);
});
