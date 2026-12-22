/**
 * FIND in a real browser over fake data (`fixtures/find-scene.tsx`): the real page and the stylesheet that ships.
 * Set `FY_FIND_SHOTS_DIR` to keep `find-<case>-<width>-<mode>-<rounding>.png` (`.jpeg` with `FY_FIND_SHOTS_TYPE=jpeg`) (390 and 1280, light and dark; Studio rounding
 * and Neumorphism, the highest).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cells, sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import type { Browser } from 'playwright-core';

setDefaultTimeout(60_000);
const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_FIND_SHOTS_DIR ?? '';
/** `FY_FIND_SHOTS_TYPE=jpeg` keeps small files (a test server's output is read back in pieces). */
const shotType = process.env.FY_FIND_SHOTS_TYPE === 'jpeg' ? 'jpeg' : 'png';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-find-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/find-scene.tsx'], {
    cwd: packageRoot,
    stderr: 'pipe',
    stdout: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the find scene did not build (${code}):\n${stderr}\n${stdout}`);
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
  { name: '390', width: 390, height: 844, scale: 2 },
  { name: '1280', width: 1_280, height: 800, scale: 1 },
] as const;
const CASES = [
  { name: 'results', ready: '[data-find-row]' },
  { name: 'failed-list', ready: '[data-find-lines]' },
  { name: 'first-run', ready: '[data-find-empty="first-run"]' },
  { name: 'indexing', ready: '[data-find-empty="indexing"]' },
  { name: 'offline', ready: '[data-find-empty="offline"]' },
  { name: 'live', ready: '[data-find-lines]' },
  { name: 'partial', ready: '[data-find-indexing]' },
  { name: 'review', ready: '[data-find-download]' },
  { name: 'phone-copy', ready: '[data-find-lines]' },
] as const;

/** The roundest rounding first, because the default run samples phone-light and desktop-dark (FY_VISUAL_GRID=full: every cell). */
const GRID = SIZES.flatMap(size =>
  (['light', 'dark'] as const).flatMap(mode =>
    (['highest', 'default'] as const).map(rounding => ({ ...size, mode, rounding, style: ROUNDING[rounding] })),
  ),
);
const FIND_CELLS = cells(GRID, { sample: ['rounding', 'style'] });

describe('Find', () => {
  for (const { name: kind, ready } of CASES)
    for (const { name, width, height, scale, mode, rounding, style } of FIND_CELLS)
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
          await tab.waitForSelector(ready, { timeout: 20_000 });
          if (kind === 'review') {
            await tab.locator('[data-find-download]').first().click();
            await tab.waitForSelector('[data-shared-install-button]', { timeout: 15_000 });
          }
          const shot = async (suffix = ''): Promise<void> => {
            if (shotsDir !== '')
              await tab.screenshot({
                type: shotType,
                ...(shotType === 'jpeg' ? { quality: 70 } : {}),
                path: join(
                  shotsDir,
                  `find-${kind}-${name}-${mode}-${rounding}${suffix}.${shotType === 'jpeg' ? 'jpg' : 'png'}`,
                ),
              });
          };
          await shot();
          // Nothing runs off the page sideways, and nothing threw.
          expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
          expect(problems).toEqual([]);
          if (kind === 'results') {
            // A page of rows, signed or not, downloaded or update, each with a real button a thumb can hit.
            expect(await tab.locator('[data-find-row]').count()).toBe(50);
            const button = await tab.locator('[data-find-download]').first().boundingBox();
            expect(button?.height ?? 0).toBeGreaterThanOrEqual(width < 600 ? 32 : 24);
          }
        } finally {
          await context.close();
        }
      });

  for (const { name, width, height } of SIZES)
    it.concurrent(`loading more pages moves nothing, and thousands of rows stay quick (${name})`, async () => {
      const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
      try {
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const tab = await context.newPage();
        await tab.goto(`${origin}/?case=many`);
        await tab.waitForSelector('[data-find-row]', { timeout: 20_000 });
        await tab.evaluate('window.__watch()');
        // Where the first row sits in the scrolling page itself, so the browser scrolling to a button is not a jump.
        const top = async (): Promise<number> =>
          await tab.evaluate(() => {
            const first = document.querySelector('[data-find-row]');
            const box = first?.closest('.overflow-y-auto');
            if (first === null || first === undefined || box === null || box === undefined) return -1;
            return Math.round(first.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop);
          });
        const before = await top();
        const started = Date.now();
        for (let page = 1; page < 10; page += 1) {
          await tab.locator('[data-find-more]').click();
          await tab.waitForFunction(
            count => document.querySelectorAll('[data-find-row]').length === count,
            (page + 1) * 50,
          );
        }
        const elapsed = Date.now() - started;
        expect(await tab.locator('[data-find-row]').count()).toBe(500);
        expect(await top(), 'the first row did not move').toBe(before);
        const shifted = Number(await tab.evaluate('window.__shifts()'));
        expect(shifted, 'layout shift while loading nine pages').toBeLessThan(0.01);
        // The time is only reported: a wall-clock bound belongs to the realworld tier, not here.
        console.log(`find: nine pages of 50 rows in ${String(elapsed)} ms (${name})`);
      } finally {
        await context.close();
      }
    });
});
