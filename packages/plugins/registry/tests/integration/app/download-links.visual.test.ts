/** All four viewports/themes in one private server run; screenshots contain fake data only. */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

const shots = process.env.FY_TEST_DOWNLOAD_LINK_SHOTS_DIR ?? '';
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;
beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-download-links-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/download-links-scene.tsx'],
    { cwd: import.meta.dir, stdout: 'pipe', stderr: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`download-link scene failed to build (${code}): ${stderr}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      if (new URL(request.url).pathname === '/app.js')
        return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      return new Response(html, { headers: { 'content-type': 'text/html', 'referrer-policy': 'no-referrer' } });
    },
  });
  if (shots !== '') await mkdir(shots, { recursive: true });
}, 180_000);
afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

async function capture(tab: Page, name: string, main?: string): Promise<void> {
  const sheet = tab.getByRole('dialog');
  if ((await sheet.count()) > 0) {
    await sheet.evaluate(async element => {
      let previous = Number.NaN;
      let stable = 0;
      for (let frame = 0; frame < 120; frame++) {
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        const box = element.getBoundingClientRect();
        const quiet = element.getAnimations().every(animation => animation.playState !== 'running');
        stable =
          Math.abs(box.top - previous) < 0.1 && quiet && box.top >= 0 && box.bottom <= innerHeight + 1 ? stable + 1 : 0;
        if (stable >= 3) return;
        previous = box.top;
      }
      throw new Error('The sheet did not settle inside the viewport.');
    });
    const title = await sheet.locator('h3').first().boundingBox();
    expect(
      title !== null && title.y >= 0 && title.y + title.height <= (tab.viewportSize()?.height ?? 0),
      `${name}: sheet title visible`,
    ).toBe(true);
  } else if (main !== undefined) await tab.locator(main).scrollIntoViewIfNeeded();
  if (main !== undefined) {
    const box = await tab.locator(main).boundingBox();
    expect(
      box !== null && box.y >= 0 && box.y + box.height <= (tab.viewportSize()?.height ?? 0),
      `${name}: main action visible`,
    ).toBe(true);
  }
  for (const button of await tab.locator('[data-download-make]').all()) {
    const aligned = await button.evaluate(element => {
      const icon = element.querySelector('svg')?.getBoundingClientRect();
      const label = element.querySelector('.kt-btn__label')?.getBoundingClientRect();
      const box = element.getBoundingClientRect();
      return (
        icon !== undefined &&
        label !== undefined &&
        Math.max(icon.top, label.top) < Math.min(icon.bottom, label.bottom) &&
        label.left >= box.left &&
        label.right <= box.right &&
        label.top >= box.top &&
        label.bottom <= box.bottom
      );
    });
    expect(aligned, `${name}: confirmation icon and label fit on one line`).toBe(true);
  }
  if (await tab.locator('[data-download-cap]:focus').count()) {
    const field = await tab.locator('[data-download-cap]').boundingBox();
    const footer = await tab.locator('[data-registry-sheet-footer="download-link"]').boundingBox();
    expect(
      field !== null && footer !== null && field.y + field.height <= footer.y,
      `${name}: focused maximum opens clears the footer`,
    ).toBe(true);
  }
  if (tab.viewportSize()?.width === 390) {
    for (const selector of [
      '[data-download-make]',
      '[data-download-copy]',
      '[data-download-native-share]',
      '[data-download-end]',
      '[data-download-end-confirm]',
    ]) {
      for (const button of await tab.locator(selector).all())
        expect((await button.boundingBox())?.height ?? 0, `${name}: ${selector} touch target`).toBeGreaterThanOrEqual(
          44,
        );
    }
  }
  const overflow = await tab.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  expect(overflow, `${name} has no sideways document scroll`).toBe(false);
  if (shots !== '') await tab.screenshot({ path: join(shots, `${name}.png`) });
}
describe('download-link owner flow', () => {
  for (const width of [390, 1280])
    for (const scheme of ['light', 'dark'] as const)
      it(`preview, copy/share, live counts and End now (${width}, ${scheme})`, async () => {
        const context = await browser.newContext({
          viewport: { width, height: width === 390 ? 844 : 900 },
          colorScheme: scheme,
          isMobile: width === 390,
          hasTouch: width === 390,
        });
        try {
          const origin = server?.url.origin ?? '';
          await context.route('**/*', async route =>
            new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
          );
          const tab = await context.newPage();
          await tab.goto(`${origin}/?theme=studio-${scheme}`);
          expect(await tab.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(width === 390);
          await tab.waitForSelector('[data-download-link-row]');
          expect(await tab.locator('[data-download-links]').textContent()).toContain('Opened 3 times');
          await capture(tab, `${width}-${scheme}-links`);
          await tab.locator('[data-registry-open]').click();
          await tab.locator('[data-registry-share]').click();
          expect(await tab.locator('[data-share-send-copy]').count()).toBe(0);
          await capture(tab, `${width}-${scheme}-registry-share`, '[data-share-invite-registry]');
          await tab.locator('[data-sheet-swipe][aria-label="Close sharing choices"]').click();
          await tab.locator('[data-registry-item-share]').click();
          await capture(tab, `${width}-${scheme}-item-share`, '[data-share-send-copy]');
          await tab.locator('[data-share-send-copy]').click();
          await tab.waitForSelector('[data-download-preview]');
          await capture(tab, `${width}-${scheme}-preview`, '[data-download-make]');
          expect(
            await tab.evaluate(
              () =>
                (window as unknown as { __linkCalls: { path: string; method: string }[] }).__linkCalls.filter(
                  call => call.method === 'POST' && call.path === '/v1/registry-links',
                ).length,
            ),
          ).toBe(0);
          await tab.locator('[data-download-kind="public"]').check();
          await tab.getByRole('combobox').click();
          await tab.getByRole('option', { name: 'Never ends' }).click();
          await tab.locator('[data-download-cap]').fill('50');
          await capture(tab, `${width}-${scheme}-anyone`, '[data-download-make]');
          await tab.locator('[data-download-make]').click();
          await tab.waitForSelector('[data-download-result]');
          await capture(tab, `${width}-${scheme}-result`, '[data-download-copy]');
          expect(await tab.locator('[data-download-qr] svg').count()).toBe(1);
          await tab.locator('[data-download-address]').focus();
          expect(
            await tab
              .locator('[data-download-address]')
              .evaluate(
                (node: HTMLInputElement) => node.selectionStart === 0 && node.selectionEnd === node.value.length,
              ),
          ).toBe(true);
          await tab.locator('[data-download-native-share]').click();
          expect(await tab.evaluate(() => (window as unknown as { __shares: string[] }).__shares.length)).toBe(1);
          expect(await tab.title()).not.toContain('#v1');
          await tab.locator('[data-sheet-swipe][aria-label="Close the link sheet"]').click();
          await tab.locator('[data-download-end]').click();
          await capture(tab, `${width}-${scheme}-end`, '[data-download-end-confirm]');
          await tab.locator('[data-download-end-confirm]').click();
          await tab.waitForFunction(() =>
            [...document.querySelectorAll('[data-download-link-row] .kt-badge')].some(
              badge => badge.textContent?.trim() === 'Ended',
            ),
          );
        } finally {
          await context.close();
        }
      }, 60_000);
});
