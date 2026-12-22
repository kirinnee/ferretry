/** The safety signals at 390/1280, light/dark, with the real sheet, site list and styles. Shots go to FY_SAFETY_SHOTS. */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Browser, Page } from 'playwright-core';
import { cells, sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

/** The default run samples phone-light and desktop-dark; FY_VISUAL_GRID=full runs all four (width x scheme). */
const CELLS = cells([390, 1280].flatMap(width => (['light', 'dark'] as const).map(mode => ({ width, mode }))));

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

/** The control is on screen, whole: scrolled into view, with every edge inside the viewport. */
async function expectWhole(page: Page, selector: string): Promise<void> {
  const target = page.locator(selector).last();
  await target.evaluate(element => element.scrollIntoView({ block: 'center', inline: 'nearest' }));
  const box = await target.boundingBox();
  const size = page.viewportSize();
  expect(box !== null && size !== null && box.y >= 0 && box.y + box.height <= size.height).toBe(true);
}

for (const { width, mode } of CELLS)
  for (const kind of ['new', 'unknown', 'flags', 'offers', 'join', 'joined']) {
    test.concurrent(`safety ${kind} (${width}, ${mode})`, async () => {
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
          expect(await page.locator('[data-will-install-note]').innerText()).toBe(
            'A first look at what this site lists today; it can change.',
          );
          await expectWhole(page, '[data-will-install-line]');
          await expectWhole(page, '[data-site-confirm]');
        } else if (kind === 'join') {
          await page.waitForSelector('[data-will-install-unavailable]');
          expect(await page.locator('[data-will-install-unavailable]').innerText()).toContain(
            'The list appears after you join',
          );
          await expectWhole(page, '[data-join-button]');
        } else if (kind === 'joined') {
          await page.locator('[data-known-redeem]').click();
          await page.waitForSelector('[data-will-install-item]');
          expect(await page.locator('[data-will-install-line]').innerText()).toBe(
            'This lists what it installs, not what it does.',
          );
          await expectWhole(page, '[data-join-open-shared]');
        } else {
          await page.waitForSelector('[data-registry-confirm]');
          const age = page.locator('[data-registry-age]');
          expect(await age.getAttribute('data-registry-age')).toBe(
            kind === 'new' || kind === 'unknown' ? 'new' : 'old',
          );
          if (kind === 'unknown') expect(await age.innerText()).toBe('Age unknown');
          if (kind === 'new' || kind === 'unknown') {
            expect(await page.locator('[data-registry-install]').innerText()).toMatch(
              kind === 'unknown' ? /^Opens in 3 days$/u : /^Opens in 2 days$/u,
            );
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
          // Pages and sheets scroll inside themselves: the second picture is the END, with the controls whole.
          const end =
            kind === 'offers'
              ? '[data-site-confirm]'
              : kind === 'join'
                ? '[data-join-button]'
                : kind === 'joined'
                  ? '[data-join-open-shared]'
                  : '[data-registry-download-now], [data-registry-install]';
          if (kind === 'offers') {
            // The note over the list is above the fold of the end picture: it gets its own.
            await page.locator('[data-site-address]').scrollIntoViewIfNeeded();
            await page.screenshot({ path: join(shots, `offers-top-${width}-${mode}.png`) });
          }
          await page.locator(end).last().scrollIntoViewIfNeeded();
          if (kind === 'new' || kind === 'unknown') await expectWhole(page, '[data-registry-download-now]');
          await page.screenshot({ path: join(shots, `${kind}-end-${width}-${mode}.png`) });
        }
      } finally {
        await context.close();
      }
    }, 60_000);
  }
