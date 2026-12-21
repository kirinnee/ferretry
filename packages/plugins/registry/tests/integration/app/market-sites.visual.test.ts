/** Device-local save proof: real screens, fake daemon answers, no host picker, no outside network. */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

const shots = process.env.FY_TEST_MARKET_SITES_SHOTS_DIR ?? '';
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;
beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-market-sites-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/market-sites-scene.tsx'],
    { cwd: import.meta.dir, stdout: 'pipe', stderr: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`market site scene failed to build (${code}): ${stderr}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(html, { headers: { 'content-type': 'text/html' } }),
  });
  if (shots !== '') await mkdir(shots, { recursive: true });
}, 180_000);
afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

async function capture(tab: Page, name: string): Promise<void> {
  const sheet = tab.getByRole('dialog');
  if (await sheet.count()) {
    // Wait for actual geometry to settle, including the kit's enter animation.
    await sheet.evaluate(async element => {
      let previous = Number.NaN;
      let stable = 0;
      for (let frame = 0; frame < 180; frame++) {
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        const box = element.getBoundingClientRect();
        stable =
          Math.abs(box.top - previous) < 0.1 &&
          element.getAnimations().every(animation => animation.playState !== 'running')
            ? stable + 1
            : 0;
        if (stable >= 3) return;
        previous = box.top;
      }
      throw new Error('Make a site sheet did not settle.');
    });
    const title = await sheet.locator('h3').boundingBox();
    expect(title !== null && title.y >= 0 && title.y + title.height <= (tab.viewportSize()?.height ?? 0)).toBe(true);
  }
  expect(
    await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    `${name}: no sideways page scroll`,
  ).toBe(true);
  for (const action of await tab
    .locator('[data-site-review], [data-site-save], [data-site-copy], [data-site-remove-confirm]')
    .all()) {
    await action.scrollIntoViewIfNeeded();
    const box = await action.boundingBox();
    expect(box !== null && box.width > 0, `${name}: action fits`).toBe(true);
    expect(
      box !== null && box.y >= 0 && box.y + box.height <= (tab.viewportSize()?.height ?? 0),
      `${name}: whole action visible`,
    ).toBe(true);
    if (tab.viewportSize()?.width === 390) expect(box?.height ?? 0, `${name}: touch target`).toBeGreaterThanOrEqual(44);
  }
  if (shots !== '') await tab.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
}

describe('marketplace site app', () => {
  for (const width of [390, 1280])
    for (const mode of ['light', 'dark'] as const)
      it(`adds and removes, reviews full files, saves or copies (${width}, ${mode})`, async () => {
        const context = await browser.newContext({
          viewport: { width, height: width === 390 ? 844 : 900 },
          colorScheme: mode,
          isMobile: width === 390,
          hasTouch: width === 390,
        });
        try {
          const origin = server?.url.origin ?? '';
          await context.route('**/*', async route =>
            new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
          );
          const tab = await context.newPage();
          const name = `${width}-${mode}`;
          await tab.goto(`${origin}/?mode=${mode}`);
          await tab.waitForSelector('[data-site-row]');
          await capture(tab, `${name}-added-sites`);
          await tab.locator('[data-site-address]').fill('https://refused.example.org');
          await tab.locator('[data-site-add]').click();
          await tab.getByRole('alert').waitFor();
          expect(await tab.locator('[data-site-add]').isDisabled()).toBe(true);
          await capture(tab, `${name}-add-refused`);
          await tab.locator('[data-site-address]').fill('https://new.example.org');
          await tab.locator('[data-site-add]').click();
          await tab.locator('[data-will-install]').waitFor();
          await capture(tab, `${name}-will-install`);
          await tab.locator('[data-site-confirm]').click();
          await tab.getByText('new.example.org', { exact: true }).waitFor();
          await tab.locator('[data-site-remove]').first().click();
          await capture(tab, `${name}-remove`);
          await tab.locator('[data-site-remove-confirm]').click();
          await tab.waitForFunction(() => document.querySelectorAll('[data-site-row]').length === 2);
          await tab.goto(`${origin}/?mode=${mode}&screen=make`);
          await tab.locator('[data-registry-open]').click();
          await tab.locator('[data-make-site]').click();
          await capture(tab, `${name}-namespace`);
          await tab.locator('[data-site-namespace]').fill('io.modelcontextprotocol.tools');
          await tab.locator('[data-site-review]').click();
          expect(await tab.getByRole('alert').textContent()).toContain(
            'io.modelcontextprotocol is the official registry’s',
          );
          await tab.locator('[data-site-namespace]').fill('io.github.kirin');
          await tab.locator('[data-site-review]').click();
          await tab.waitForSelector('[data-site-preview]');
          expect(await tab.locator('[data-site-file]').count()).toBe(4);
          expect(await tab.locator('[data-site-file]').last().getAttribute('data-site-file')).toBe(
            '.ferretry-site.json',
          );
          await capture(tab, `${name}-review`);
          await tab.evaluate(() => {
            (window as unknown as { __conflict: boolean }).__conflict = true;
          });
          await tab.locator('[data-site-save]').click();
          await tab.getByRole('alert').waitFor();
          expect(await tab.locator('[aria-label="Files in the way"]').textContent()).toContain('my-notes.md');
          await capture(tab, `${name}-folder-refused`);
          await tab.evaluate(() => {
            (window as unknown as { __conflict: boolean }).__conflict = false;
          });
          await tab.locator('[data-site-save]').click();
          await tab.getByText('Saved 4 files in market-site', { exact: true }).waitFor();
          expect(await tab.locator('[data-site-done]').textContent()).toBe('Done');
          expect(await tab.locator('[data-site-save]').textContent()).toBe('Save again…');
          expect(
            await tab.evaluate(() => (window as unknown as { __folderWrites: unknown[] }).__folderWrites.length),
          ).toBe(4);
          expect(
            await tab.evaluate(
              () =>
                (window as unknown as { __siteCalls: { path: string }[] }).__siteCalls.filter(
                  call => call.path === '/v1/registry-site/preview',
                ).length,
            ),
          ).toBe(1);
          await capture(tab, `${name}-saved`);
          await tab.goto(`${origin}/?mode=${mode}&screen=make&picker=none`);
          await tab.locator('[data-registry-open]').click();
          await tab.locator('[data-make-site]').click();
          await tab.locator('[data-site-namespace]').fill('io.github.kirin');
          await tab.locator('[data-site-review]').click();
          await tab.locator('[data-site-copy]').scrollIntoViewIfNeeded();
          expect(await tab.locator('[data-site-save]').count()).toBe(0);
          expect(await tab.locator('a[download]').count()).toBe(0);
          await tab.locator('[data-site-copy]').click();
          await tab
            .getByText('Command copied. Replace <folder> with an empty folder’s path.', { exact: true })
            .waitFor();
          expect(await tab.evaluate(() => (window as unknown as { __copied: string[] }).__copied[0])).toContain(
            'fy registry site',
          );
          await capture(tab, `${name}-copy-command`);
          await tab.goto(`${origin}/?mode=${mode}&screen=find`);
          await tab.getByText('Weather from a public marketplace site.', { exact: true }).waitFor();
          await tab.waitForFunction(() => document.querySelector('.opacity-60') === null);
          expect(await tab.locator('body').textContent()).toContain('market.example.org');
          await capture(tab, `${name}-find`);
          await tab.goto(`${origin}/?mode=${mode}&screen=public`);
          await tab.getByText('market.example.org', { exact: false }).first().waitFor();
          expect(await tab.getByRole('dialog').textContent()).toContain('Nobody signed this.');
          await capture(tab, `${name}-public-review`);
        } finally {
          await context.close();
        }
      }, 90_000);
});
