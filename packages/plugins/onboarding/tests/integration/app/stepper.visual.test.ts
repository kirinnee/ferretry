/**
 * THE FIRST-RUN STEPPER on a machine's Home (`fixtures/stepper-scene.tsx`), in a real browser on a phone and a desktop,
 * in light and dark, over fake data. Set `FY_STEPPER_SHOTS_DIR` to keep `<viewport>-<scheme>-<case>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { cells, sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(30_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_STEPPER_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-stepper-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/stepper-scene.tsx'],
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
  { name: '1280', width: 1_280, height: 800, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;
/** The sampled cells: one phone-light and one desktop-dark by default, all of them under FY_VISUAL_GRID=full. */
const CELLS = cells(
  VIEWPORTS.flatMap(viewport =>
    (['light', 'dark'] as const).map(scheme => ({ viewport, scheme, width: viewport.width })),
  ),
);

describe('the first-run stepper', () => {
  for (const { viewport, scheme } of CELLS)
    it(`shows done, current and next without sideways scroll, with one highlight (${viewport.name}, ${scheme})`, async () => {
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
        colorScheme: scheme,
        deviceScaleFactor: viewport.phone ? 2 : 1,
        hasTouch: viewport.phone,
        isMobile: viewport.phone,
      });
      const origin = server?.url.origin ?? '';
      await context.route('**/*', async route =>
        new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
      );
      const tab = await context.newPage();
      try {
        for (const scene of ['none', 'fresh', 'skipped', 'setup', 'project', 'paused', 'resumed', 'done'] as const) {
          await tab.goto(`${origin}/?theme=studio-${scheme}&case=${scene}`);
          await tab.waitForSelector('[data-scene-ready]');
          const stepper = await tab.$$('[data-first-run-stepper]');
          expect(stepper.length, `${scene}: the stepper is drawn once, or not at all`).toBe(scene === 'none' ? 0 : 1);
          if (scene !== 'none' && scene !== 'done') {
            expect(await tab.$$('[aria-current="step"]'), `${scene}: one current step`).toHaveLength(1);
            expect(await tab.$$('[data-first-run-stepper-action]'), `${scene}: one button`).toHaveLength(1);
            expect(await tab.$$('button[data-variant="primary"]'), `${scene}: one highlight`).toHaveLength(1);
          }
          const overflow = await tab.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          );
          expect(overflow, `${scene}: the page does not scroll sideways`).toBeLessThanOrEqual(0);
          if (shotsDir !== '')
            await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${scheme}-${scene}.png`), fullPage: true });
        }
      } finally {
        await context.close();
      }
    });
});
