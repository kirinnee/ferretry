/**
 * The Loops rounds panel with a step back, in a real browser over fake data (`fixtures/round-detail-scene.tsx`: the REAL
 * `RoundDetailSections`): at a phone width (390) and a desktop width (1280), light and dark, with a short and with a long invariant.
 * The one row `Stepped back after round 3: <decision>, invariant: <invariant>` is drawn once, nothing scrolls sideways, and every
 * text run holds 4.5:1 against what is behind it. Set `FY_LOOPS_SHOTS_DIR` to keep a PNG per look. A layout check; the render check
 * on a real daemon is a separate act.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium, textContrast } from '@ferretry/app/testing/browser';
import type { Browser } from 'playwright-core';

setDefaultTimeout(120_000);
const shotsDir = process.env.FY_LOOPS_SHOTS_DIR ?? '';
const VIEWPORTS = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'desktop', width: 1_280, height: 900 },
] as const;

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-loops-round-detail-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/round-detail-scene.tsx'],
    { cwd: import.meta.dir, stderr: 'pipe', stdout: 'pipe' },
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
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html,body{margin:0}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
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
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

describe('the step back row on the rounds panel', () => {
  for (const viewport of VIEWPORTS)
    for (const mode of ['light', 'dark'] as const)
      for (const long of [false, true])
        it(`${viewport.name} ${mode}${long ? ' with long words' : ''}: one row, no sideways scroll, readable`, async () => {
          const context = await browser.newContext({
            viewport: { width: viewport.width, height: viewport.height },
            colorScheme: mode,
            reducedMotion: 'reduce',
            deviceScaleFactor: 2,
          });
          const origin = (server as ReturnType<typeof Bun.serve>).url.origin;
          await context.route('**/*', async route =>
            new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
          );
          try {
            const tab = await context.newPage();
            const errors: string[] = [];
            tab.on('pageerror', error => errors.push(error.message));
            await tab.goto(`${origin}/?theme=studio-${mode}${long ? '&long=1' : ''}`);
            await tab.waitForSelector('[data-step-back]', { state: 'visible' });
            expect(errors).toEqual([]);
            expect(await tab.locator('[data-step-back]').count()).toBe(1);
            const text = (await tab.locator('[data-step-back]').textContent()) ?? '';
            expect(text).toContain('Stepped back after round 3: redesign, invariant: ');
            expect(await tab.evaluate('document.documentElement.scrollWidth - window.innerWidth')).toBeLessThanOrEqual(
              0,
            );
            const row = await tab.locator('[data-step-back]').boundingBox();
            expect((row?.x ?? -1) + (row?.width ?? 0)).toBeLessThanOrEqual(viewport.width);
            const contrast = await textContrast(tab, { within: '[data-scene]', floor: 4.5 });
            expect(contrast.checked).toBeGreaterThan(3);
            expect(contrast.failures).toEqual([]);
            if (shotsDir !== '')
              await tab.screenshot({
                animations: 'disabled',
                fullPage: true,
                path: join(shotsDir, `step-back-${viewport.name}-${mode}${long ? '-long' : ''}.png`),
              });
          } finally {
            await context.close();
          }
        });
});
