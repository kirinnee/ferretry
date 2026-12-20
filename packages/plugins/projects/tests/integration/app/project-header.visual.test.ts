/**
 * The project page's header facts and "needs you" strip in a real browser: the REAL detail page over a scripted daemon
 * (fake names, no network), at 390 and 1280, light and dark, asserting the strip's words, 44 px targets and no sideways
 * scroll in each state.
 *
 *   both     2 asks and 1 red check: two buttons
 *   asks     only asks
 *   checks   only a red check
 *   failed   the PRs read failed: "Couldn’t check PRs" beside 2 asks (a failed read is never "nothing")
 *   none     nothing needs the owner: no strip at all
 *   bare     no account linked: the header says so
 *
 * Set `FY_PROJECT_HEADER_SHOTS_DIR` to keep `<viewport>-<scheme>-<state>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_PROJECT_HEADER_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-project-header-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/project-header-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the scene did not build (${code}):\n${stderr}\n${stdout}`);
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
      return new Response(page, { headers: { 'content-type': 'text/html' } });
    },
  });
  browser = await sharedChromium();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [
  { name: '390', width: 390, height: 844, phone: true },
  { name: '1280', width: 1_280, height: 900, phone: false },
] as const;

const STATES: readonly {
  name: string;
  query: string;
  strip: readonly string[];
  account: string;
  /** The line a failed source shows. */
  note?: string;
}[] = [
  { name: 'both', query: 'needs=both', strip: ['2 asks', '1 red check'], account: '@adelphi' },
  { name: 'asks', query: 'needs=asks', strip: ['2 asks'], account: '@adelphi' },
  { name: 'checks', query: 'needs=checks', strip: ['1 red check'], account: '@adelphi' },
  { name: 'failed', query: 'needs=failed', strip: ['2 asks'], account: '@adelphi', note: 'Couldn’t check PRs' },
  { name: 'none', query: 'needs=none', strip: [], account: '@adelphi' },
  { name: 'bare', query: 'needs=both&account=0', strip: ['2 asks', '1 red check'], account: 'No account linked' },
];

for (const viewport of VIEWPORTS)
  for (const scheme of ['light', 'dark'] as const)
    describe(`project header and needs strip: ${viewport.name} ${scheme}`, () => {
      for (const state of STATES)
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
            await page.goto(`${origin}/?theme=studio-${scheme}&${state.query}`);
            await page.waitForSelector('[data-project-facts]');
            await page.evaluate(async () => await document.fonts.ready);
            await page.waitForTimeout(400);
            if (shotsDir !== '')
              await page.screenshot({ path: join(shotsDir, `${viewport.name}-${scheme}-${state.name}.png`) });
            expect(await page.locator('[data-project-facts]').textContent()).toContain(state.account);
            const buttons = await page.locator('[data-project-need]').allInnerTexts();
            expect(buttons).toEqual([...state.strip]);
            if (state.note !== undefined)
              expect(await page.locator('[data-project-need-note]').allInnerTexts()).toEqual([state.note]);
            if (state.strip.length === 0 && state.note === undefined)
              expect(await page.locator('[data-project-needs]').count()).toBe(0);
            for (const box of await page
              .locator('[data-project-need]')
              .evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height)))
              expect(box, 'a strip button is at least 44 px tall').toBeGreaterThanOrEqual(44);
            const overflow = await page.evaluate(
              () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
            );
            expect(overflow, 'the page never scrolls sideways').toBeLessThanOrEqual(0);
          } finally {
            await context.close();
          }
        });
    });
