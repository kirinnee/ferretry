/** Real Accounts UI at 390/1280; synthetic metadata only. Mobbin: 1Password item list and detail (MOBBIN.md). */
import { afterAll, beforeAll, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve>;
const shots = process.env.FY_GIT_SHOTS_DIR;
beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'accounts-git-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/git-accounts-scene.tsx'],
    { cwd: import.meta.dir, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`git accounts scene: ${stderr}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1)!) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: req =>
      new URL(req.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(
            `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
            { headers: { 'content-type': 'text/html' } },
          ),
  });
  if (shots) await mkdir(shots, { recursive: true });
}, 180_000);
afterAll(async () => {
  server?.stop(true);
  if (directory) await rm(directory, { recursive: true, force: true });
});

for (const width of [390, 1280])
  it(`Git accounts in the list and their detail fit at ${width}px`, async () => {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
    try {
      const origin = server.url.origin;
      await context.route('**/*', async route =>
        new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
      );
      const page = await context.newPage();
      await page.goto(origin);
      await page.waitForSelector('[data-accounts-git-row]');
      const check = async (state: string) => {
        await page.evaluate(async () => await document.fonts.ready);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
        ).toBeLessThanOrEqual(0);
        if (shots) await page.screenshot({ path: join(shots, `${width}-${state}.png`), fullPage: true });
      };
      await check('list');
      expect(await page.locator('[data-accounts-git-row]').count()).toBe(2);
      for (const row of await page.locator('[data-accounts-git-row] button').all())
        expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await page.locator('[data-accounts-git-row] button').first().click();
      expect(await page.locator('[data-accounts-git-keys]').textContent()).toContain('SHA256:');
      expect((await page.locator('[data-accounts-git-manage]').boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await check('detail');
    } finally {
      await context.close();
    }
  }, 120_000);
