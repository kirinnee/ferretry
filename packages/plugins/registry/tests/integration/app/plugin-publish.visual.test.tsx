/** The real Plugins row and existing publish sheet at phone/desktop widths in both themes; all data is fake. */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve>;
const shots = process.env.FY_TEST_REGISTRY_SHOTS ?? '';
beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'fy-plugin-publish-scene-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/plugin-publish-scene.tsx'],
    { cwd: import.meta.dir, stdout: 'pipe', stderr: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`Scene build failed: ${stderr}\n${stdout}`);
  const files = JSON.parse(stdout.trim().split('\n').at(-1)!) as { css: string; js: string };
  const css = await readFile(files.css, 'utf8');
  const js = await readFile(files.js, 'utf8');
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (path === '/') return new Response(html, { headers: { 'content-type': 'text/html' } });
      return new Response('not here', { status: 404 });
    },
  });
  if (shots !== '') await mkdir(shots, { recursive: true });
}, 180_000);
afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { recursive: true, force: true });
});

test('only added rows offer publication, the full review stays readable, and preview makes no publication', async () => {
  for (const theme of ['studio-light', 'studio-dark'])
    for (const width of [390, 1280]) {
      const context = await browser.newContext({
        viewport: { width, height: width === 390 ? 844 : 900 },
        reducedMotion: 'reduce',
      });
      try {
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === server.url.origin ? await route.continue() : await route.abort(),
        );
        const page = await context.newPage();
        const failures: string[] = [];
        page.on('pageerror', error => failures.push(error.message));
        await page.goto(`${server.url.origin}/?theme=${theme}`);
        await page.waitForSelector('html[data-scene-ready="1"]');
        expect(await page.locator('[aria-label="Add standup to a registry"]').count()).toBe(1);
        expect(await page.locator('[data-plugin-row="notes"] button').count()).toBe(0);
        if (shots !== '') await page.screenshot({ path: join(shots, `plugins-${width}-${theme}.png`), fullPage: true });
        await page.getByRole('button', { name: 'Add standup to a registry' }).click();
        await page.locator('[data-registry-preview]').click();
        await page.waitForSelector('[data-registry-preview-block]');
        expect(await page.locator('[data-review-file]').count()).toBe(3);
        const action = await page.locator('[data-registry-sheet-footer="add"] [data-registry-add]').boundingBox();
        expect(action).not.toBeNull();
        expect(action!.y + action!.height).toBeLessThanOrEqual((width === 390 ? 844 : 900) + 1);
        expect(await page.locator('[data-registry-preview-block]').innerText()).toContain('hello:');
        expect(await page.locator('[data-registry-preview-block]').innerText()).toContain(
          'Keep a token in the secret store by name.',
        );
        expect(await page.locator('[data-registry-problems]').innerText()).toContain('.env');
        const metrics = (await page.evaluate(
          '({ inner: innerWidth, scroll: document.documentElement.scrollWidth })',
        )) as { inner: number; scroll: number };
        expect(metrics.scroll).toBeLessThanOrEqual(metrics.inner);
        expect(failures).toEqual([]);
        if (shots !== '') {
          await page.locator('[data-registry-sheet-body="add"]').evaluate(element => {
            element.scrollTop = 0;
          });
          await page.screenshot({ path: join(shots, `review-${width}-${theme}.png`), fullPage: true });
          const scroll = await page.locator('[data-registry-sheet-body="add"]').evaluate(element => {
            element.scrollTop = element.scrollHeight;
            return element.scrollTop;
          });
          expect(scroll).toBeGreaterThan(0);
          await page.screenshot({ path: join(shots, `files-${width}-${theme}.png`), fullPage: true });
        }
      } finally {
        await context.close();
      }
    }
}, 180_000);
