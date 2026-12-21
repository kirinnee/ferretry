/**
 * THE BOARD'S PANELS ON THE TOPIC PAGE in a real browser (Work E16): the tree E7b's route answers, drawn in lanes with a child one
 * step in under its parent, its waits, and the health line above it. Phone and desktop, light and dark. Set `FY_G5_SHOTS_DIR` to keep
 * `topic-tasks-<width>-<mode>.png`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import type { Browser } from 'playwright-core';

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_G5_SHOTS_DIR ?? '';

let browser: Browser;
let built = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  built = await mkdtemp(join(tmpdir(), 'ferretry-topic-tasks-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', built, '--entry', 'fixtures/topic-tasks-scene.tsx'],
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
  if (code !== 0) throw new Error(`the topic tasks scene did not build (${code}):\n${stderr}\n${stdout}`);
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
  browser = await sharedChromium();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (built !== '') await rm(built, { force: true, recursive: true });
});

const SIZES = [
  { name: '390', width: 390, height: 844, scale: 2 },
  { name: '1440', width: 1_440, height: 900, scale: 1 },
] as const;

describe('the topic page’s Board panels', () => {
  for (const { name, width, height, scale } of SIZES)
    for (const mode of ['light', 'dark'] as const)
      it(`draws the tree in lanes under a health line (${name}, ${mode})`, async () => {
        const context = await browser.newContext({
          viewport: { width, height },
          colorScheme: mode,
          deviceScaleFactor: scale,
        });
        try {
          const origin = server?.url.origin ?? '';
          await context.route('**/*', async route =>
            new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
          );
          const tab = await context.newPage();
          await tab.goto(`${origin}/?theme=studio-${mode}`);
          await tab.waitForSelector('[data-task]', { timeout: 10_000 });
          expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
          expect(await tab.locator('[data-health]').textContent()).toContain('At risk');
          expect(await tab.locator('[data-health]').textContent()).toContain('1 blocked, 1 need you');
          expect(await tab.locator('.fy-board-lane__name').allTextContents()).toEqual([
            'Spec',
            'Ready',
            'Doing',
            'Done',
          ]);
          // The tree: a child sits one step in under its parent, the grandchild one more, and each names its parent.
          const lefts = await Promise.all(
            ['F1', 'F2', 'F3'].map(
              async id => (await tab.locator(`[data-task="${id}"]`).boundingBox())?.x ?? Number.NaN,
            ),
          );
          expect(lefts[0]! < lefts[1]! && lefts[1]! < lefts[2]!).toBe(true);
          expect(await tab.locator('[data-task="F3"] [data-under]').textContent()).toBe('under Build the Tasks tab');
          expect(await tab.locator('[data-task="F3"]').textContent()).toContain('waits: build-after F2');
          // Nothing leaves the screen: the long title wraps.
          const inside = await tab
            .locator('[data-task]')
            .evaluateAll(each => each.every(node => node.getBoundingClientRect().right <= window.innerWidth));
          expect(inside).toBe(true);
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `topic-tasks-${name}-${mode}.png`) });
        } finally {
          await context.close();
        }
      }, 90_000);
});
