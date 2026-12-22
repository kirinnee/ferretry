/** The public installer at 390/1280, light/dark, with the real sheet, styles, thumb controls and a real themed page. */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Browser } from 'playwright-core';
import { cells, sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;
let browser: Browser;
const shots = process.env.FY_PUBLIC_SHOTS ?? '';
beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-public-review-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/public-install-scene.tsx'],
    { cwd: import.meta.dir, stdout: 'pipe', stderr: 'pipe' },
  );
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`The public review scene failed to build (${code}): ${err}\n${out}`);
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

test.concurrent('the installed MCP link opens the exact stored row through the registered Settings surface, without turning it on', async () => {
  const origin = server?.url.origin;
  if (origin === undefined) throw new Error('The scene server did not start.');
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    await context.route('**/*', async route =>
      new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
    );
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${origin}/?case=mcp&mode=light`);
    await page.locator('[data-registry-install]').click();
    await page.waitForSelector('[data-public-installed]');
    expect(await page.locator('[data-public-installed]').innerText()).toContain('Installed, switched off.');
    await page.locator('[data-public-stored-link]').click();
    await page.waitForURL(`${origin}/d/alpha/settings/mcp?stored=weather`);
    const row = page.locator('[data-mcp-stored-row="weather"][data-linked]');
    await row.waitFor({ state: 'visible' });
    expect(await row.innerText()).toContain('From registry.modelcontextprotocol.io, not signed by a person');
    expect(await row.getByRole('button', { name: 'Turn on…', exact: true }).count()).toBe(1);
    expect(await page.locator('[data-mcp-stored-row="another-server"][data-linked]').count()).toBe(0);
    expect(await row.locator('code').count()).toBe(0);
    expect(await page.evaluate(() => sessionStorage.getItem('public-auto-activation'))).toBeNull();
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

const GRID = [390, 1280].flatMap(width => (['light', 'dark'] as const).map(mode => ({ width, mode })));

// Every kind (a review, a refusal, an address) runs; only the width x scheme grid is sampled (FY_VISUAL_GRID=full: all four).
for (const { width, mode } of cells(GRID))
  for (const kind of ['mcp', 'update', 'skill', 'signed', 'address', 'error']) {
    test.concurrent(`public ${kind} (${width}, ${mode})`, async () => {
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
        if (kind === 'skill') {
          await page.getByRole('combobox', { name: 'Install into', exact: true }).click();
          await page.getByRole('option', { name: 'A project', exact: true }).click();
          await page.getByRole('combobox', { name: 'Project', exact: true }).click();
          await page.getByRole('option', { name: 'Notes', exact: true }).click();
          await page.getByRole('combobox', { name: 'For which agent', exact: true }).click();
          await page.getByRole('option', { name: 'Claude', exact: true }).click();
          await page.locator('[data-public-review]').click();
        }
        await page.waitForSelector(
          kind === 'address'
            ? '[data-public-address]'
            : kind === 'error'
              ? '[data-registry-failure]'
              : '[data-registry-confirm]',
        );
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        const sheet = await page
          .locator('[data-registry-sheet="public-install"]')
          .evaluate(element => ({ width: element.clientWidth, scroll: element.scrollWidth }));
        expect(sheet.scroll).toBeLessThanOrEqual(sheet.width);
        const background = await page.evaluate(() => {
          const color = getComputedStyle(document.body).backgroundColor;
          const canvas = document.createElement('canvas');
          canvas.width = 1;
          canvas.height = 1;
          const paint = canvas.getContext('2d');
          if (paint === null) throw new Error('No canvas for the page color measurement.');
          paint.fillStyle = color;
          paint.fillRect(0, 0, 1, 1);
          const pixel = [...paint.getImageData(0, 0, 1, 1).data];
          return { color, channels: pixel.slice(0, 3), alpha: pixel[3] };
        });
        expect(background.channels).toHaveLength(3);
        expect(background.alpha).toBe(255);
        const brightness = background.channels.reduce((sum, channel) => sum + channel, 0);
        if (mode === 'dark') expect(brightness).toBeLessThan(384);
        else expect(brightness).toBeGreaterThan(384);
        for (const button of await page.getByRole('dialog').locator('button:visible').all()) {
          const box = await button.boundingBox();
          expect(box).not.toBeNull();
          expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
          expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
        }
        if (kind === 'mcp' || kind === 'update') {
          expect(await page.locator('[data-registry-target]').count()).toBe(0);
          expect(await page.locator('[data-registry-confirm]').innerText()).toContain(
            'npx -y @example/weather@2.3.4 --mode=read-only',
          );
          expect(await page.locator('[data-review-line^="REGION suggestion"] .font-mono').innerText()).toBe('west');
        }
        if (kind === 'error') expect(await page.locator('[data-public-mcp-note]').count()).toBe(0);
        if (kind === 'signed') expect(await page.locator('[data-registry-first-seen]').count()).toBe(1);
        if (kind === 'skill') {
          const text = await page.locator('[data-registry-sheet="public-install"]').innerText();
          expect(text).toContain('main, at commit bbbbbbb');
          expect(text).toContain('notes · commit bbbbbbb');
        }
        if (shots !== '') await page.screenshot({ path: join(shots, `public-${kind}-${width}-${mode}.png`) });
        if (kind === 'mcp') {
          await page.locator('[data-registry-install]').click();
          await page.waitForSelector('[data-public-installed]');
          expect(await page.locator('[data-public-stored-link]').getAttribute('href')).toBe(
            '/d/alpha/settings/mcp?stored=weather',
          );
          if (shots !== '') await page.screenshot({ path: join(shots, `public-installed-${width}-${mode}.png`) });
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  }
