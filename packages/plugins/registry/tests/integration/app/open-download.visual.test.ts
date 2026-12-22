import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Browser } from 'playwright-core';
import { cells, sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;
let browser: Browser;
const shots = process.env.FY_TEST_REGISTRY_LINK_SHOTS ?? '';
beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-open-link-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/open-download-scene.tsx'],
    { cwd: import.meta.dir, stdout: 'pipe', stderr: 'pipe' },
  );
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw Error(`Link scene build failed: ${err}`);
  const manifest = JSON.parse(out.trim().split('\n').at(-1) ?? '{}') as { css: string; js: string };
  const [css, js] = await Promise.all([readFile(manifest.css, 'utf8'), readFile(manifest.js, 'utf8')]);
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/scene.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/scene.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(html, { headers: { 'content-type': 'text/html' } }),
  });
  if (shots !== '') await mkdir(shots, { recursive: true });
}, 240_000);
afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { recursive: true, force: true });
});

const GRID = [390, 1280].flatMap(width => (['light', 'dark'] as const).map(mode => ({ width, mode })));
// Every scene runs; the width x scheme grid is sampled (phone-light, desktop-dark) unless FY_VISUAL_GRID=full.
const CELLS = cells(GRID);
for (const { width, mode } of CELLS)
  for (const scene of [
    'unpaired',
    'ready',
    'review',
    'gone',
    'two-machines',
    'skill-review',
    'no-permission',
    'rate-limited',
    'review-button',
  ]) {
    test.concurrent(`open download ${scene} (${width}, ${mode})`, async () => {
      const origin = server?.url.origin;
      if (origin === undefined) throw Error('no scene server');
      const context = await browser.newContext({
        viewport: { width, height: width === 390 ? 844 : 900 },
        colorScheme: mode,
        timezoneId: 'America/Los_Angeles',
        reducedMotion: 'reduce',
        hasTouch: width === 390,
        isMobile: width === 390,
      });
      try {
        await context.route('**/*', route =>
          new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
        );
        const page = await context.newPage();
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(`${origin}/?case=${scene}&mode=${mode}`);
        if (scene === 'skill-review') {
          await page.getByRole('combobox', { name: 'Install into', exact: true }).click();
          await page.getByRole('option', { name: 'A project', exact: true }).click();
          await page.getByRole('combobox', { name: 'Project', exact: true }).click();
          await page.getByRole('option', { name: 'Design', exact: true }).click();
          await page.getByRole('combobox', { name: 'For which agent', exact: true }).click();
          await page.getByRole('option', { name: 'Claude', exact: true }).click();
          await page.locator('[data-public-review]').click();
        }
        if (['review', 'skill-review', 'review-button'].includes(scene))
          await page.waitForSelector('[data-registry-confirm]');
        else if (scene === 'gone')
          await page.getByRole('heading', { name: 'This link no longer works', exact: true }).waitFor();
        else await page.getByText('Opens once.', { exact: false }).waitFor();
        if (['ready', 'two-machines', 'no-permission', 'rate-limited'].includes(scene)) {
          await page.getByRole('button', { name: 'Choose a machine', exact: true }).click();
          if (scene === 'two-machines')
            await page.getByRole('button', { name: 'Studio desktop', exact: true }).waitFor();
          else if (scene === 'no-permission')
            await page
              .getByText(
                'This device may not install here. The link has not been used. Open it on a device that may.',
                { exact: true },
              )
              .waitFor();
          else {
            await page.getByRole('button', { name: 'Open copy', exact: true }).waitFor();
            if (scene === 'rate-limited') {
              await page.getByRole('button', { name: 'Open copy', exact: true }).click();
              await page.getByText('The link has not been used. Try again in 17 seconds.', { exact: true }).waitFor();
            }
          }
        }
        if (scene === 'review-button') await page.locator('[data-registry-install]').scrollIntoViewIfNeeded();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        expect(await page.locator('body').textContent()).not.toContain('A'.repeat(43));
        expect(await page.locator('body').textContent()).not.toContain('fy_daemon_');
        if (scene === 'review' || scene === 'review-button') {
          expect(await page.locator('body').textContent()).toContain('First time you install from this signer.');
          expect(await page.locator('body').textContent()).toContain('Review ends at');
          expect(await page.locator('body').textContent()).toContain('switched off');
        }
        for (const button of await page.locator('button:visible').all()) {
          const box = await button.boundingBox();
          expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
        }
        expect(errors).toEqual([]);
        if (shots !== '') await page.screenshot({ path: join(shots, `${scene}-${width}-${mode}.png`), fullPage: true });
      } finally {
        await context.close();
      }
    });
  }
