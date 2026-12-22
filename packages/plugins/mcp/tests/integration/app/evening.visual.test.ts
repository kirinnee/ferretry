import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { cells, sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

/** The default run samples phone-light and desktop-dark; FY_VISUAL_GRID=full runs all four (width x scheme). */
const CELLS = cells([390, 1280].flatMap(width => (['light', 'dark'] as const).map(mode => ({ width, mode }))));

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;
const shots = process.env.FY_W5_SHOTS_DIR ?? '';

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-evening-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/evening-scene.tsx'],
    {
      cwd: import.meta.dir,
      stderr: 'pipe',
      stdout: 'pipe',
    },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`Evening scene failed to build: ${stderr}`);
  const built = JSON.parse(stdout.trim().split('\n').at(-1)!) as { css: string; js: string };
  const [css, js] = await Promise.all([readFile(built.css, 'utf8'), readFile(built.js, 'utf8')]);
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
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
  if (directory !== '') await rm(directory, { recursive: true, force: true });
});

for (const { width, mode } of CELLS) {
  test(`evening ask and linked Sign-ins list fit ${width}px ${mode}`, async () => {
    const context = await browser.newContext({
      viewport: { width, height: 900 },
      colorScheme: mode,
      timezoneId: 'America/Los_Angeles',
      isMobile: width === 390,
      hasTouch: width === 390,
    });
    const origin = server!.url.origin;
    await context.route('**/*', route =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    );
    const tab = await context.newPage();
    try {
      await tab.goto(`${origin}/?theme=studio-${mode}`);
      await tab.getByRole('region', { name: 'Sign in before bed' }).waitFor();
      expect(await tab.getByRole('link', { name: 'Sign in', exact: true }).count()).toBe(3);
      expect(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (shots !== '') await tab.screenshot({ path: join(shots, `${width}-${mode}-ask.png`), fullPage: true });
      const link = tab.getByRole('link', { name: 'Sign in', exact: true }).first();
      const href = await link.getAttribute('href');
      expect(href).toContain('/settings/mcp/sign-ins#sign-in-aws');
      // Keep the chosen theme for the fixture after the real link's navigation.
      await tab.goto(`${origin}${href!.replace('#', `?theme=studio-${mode}#`)}`);
      await tab.locator('[data-sign-ins-list]').waitFor();
      expect(await tab.locator('[data-sign-in-start]').count()).toBe(3);
      expect(await tab.locator('[data-sign-in-row="aws · work"]').getAttribute('id')).toBe(
        'sign-in-aws%20%C2%B7%20work',
      );
      expect(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (shots !== '') await tab.screenshot({ path: join(shots, `${width}-${mode}-list.png`), fullPage: true });
    } finally {
      await context.close();
    }
  }, 60_000);
}
