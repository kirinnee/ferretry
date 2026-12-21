/** The safety signals at 390/1280, light/dark, with the real sheet, site list and styles. Shots go to FY_SAFETY_SHOTS. */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;
let browser: Browser;
const shots = process.env.FY_SAFETY_SHOTS ?? '';
beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-safety-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/safety-signals-scene.tsx'],
    { cwd: import.meta.dir, stdout: 'pipe', stderr: 'pipe' },
  );
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`The safety scene failed to build (${code}): ${err}\n${out}`);
  const manifest = JSON.parse(out.trim().split('\n').at(-1) ?? '{}') as { css: string; js: string };
  const [css, js] = await Promise.all([readFile(manifest.css, 'utf8'), readFile(manifest.js, 'utf8')]);
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(html, { headers: { 'content-type': 'text/html' } }),
  });
  if (shots !== '') await mkdir(shots, { recursive: true });
}, 240_000);
afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { recursive: true, force: true });
});

for (const width of [390, 1280])
  for (const mode of ['light', 'dark'] as const)
    for (const kind of ['new', 'flags', 'offers']) {
      test(`safety ${kind} (${width}, ${mode})`, async () => {
        const origin = server?.url.origin;
        if (origin === undefined) throw new Error('The scene server did not start.');
        const context = await browser.newContext({
          viewport: { width, height: width === 390 ? 844 : 900 },
          colorScheme: mode,
          reducedMotion: 'reduce',
          hasTouch: width === 390,
          isMobile: width === 390,
        });
        try {
          await context.route('**/*', async route =>
            new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
          );
          const page = await context.newPage();
          const errors: string[] = [];
          page.on('pageerror', error => errors.push(error.message));
          await page.goto(`${origin}/?case=${kind}&mode=${mode}`);
          if (kind === 'offers') {
            await page.locator('[data-site-address]').fill('https://market.example.org');
            await page.locator('[data-site-add]').click();
            await page.waitForSelector('[data-will-install]');
            expect(await page.locator('[data-will-install-line]').innerText()).toBe(
              'This lists what it installs, not what it does.',
            );
          } else {
            await page.waitForSelector('[data-registry-confirm]');
            const age = page.locator('[data-registry-age]');
            expect(await age.getAttribute('data-registry-age')).toBe(kind === 'new' ? 'new' : 'old');
            if (kind === 'new') {
              expect(await page.locator('[data-registry-install]').innerText()).toMatch(/^Opens in 2 days$/u);
              expect(await page.locator('[data-registry-download-now]').innerText()).toBe('Download now');
              for (const button of await page.getByRole('dialog').locator('button:visible').all()) {
                const box = await button.boundingBox();
                expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
              }
            }
          }
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
          expect(errors).toEqual([]);
          if (shots !== '') {
            await page.screenshot({ path: join(shots, `${kind}-${width}-${mode}.png`), fullPage: true });
            if (kind !== 'offers') {
              // the sheet scrolls inside itself: the buttons are at its end
              await page.locator('[data-registry-install]').scrollIntoViewIfNeeded();
              await page.screenshot({ path: join(shots, `${kind}-end-${width}-${mode}.png`) });
            }
          }
        } finally {
          await context.close();
        }
      }, 60_000);
    }
