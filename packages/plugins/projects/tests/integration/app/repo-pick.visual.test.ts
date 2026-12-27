import { afterAll, beforeAll, describe, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);
const packageRoot = import.meta.dir;
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-repo-pick-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/repo-pick-scene.tsx'], {
    cwd: packageRoot,
    stderr: 'pipe',
    stdout: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      if (new URL(request.url).pathname === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      return new Response(page, { headers: { 'content-type': 'text/html' } });
    },
  });
  browser = await sharedChromium();
}, 180_000);
afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

describe('repository picker pictures', () => {
  it('shoots page 4 at 390 and 1280, dark and light', async () => {
    const out = process.env.FY_SHOTS_DIR ?? '/tmp/repo-shots';
    await mkdir(out, { recursive: true });
    const origin = `http://127.0.0.1:${server?.port}`;
    for (const [width, height] of [[390, 844], [1280, 720]] as const)
      for (const theme of ['studio-dark', 'studio-light']) {
        const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
        const tab = await context.newPage();
        await tab.goto(`${origin}/?theme=${theme}&many=1`);
        await tab.waitForSelector('[data-choice]', { timeout: 15_000 });
        await tab.waitForTimeout(400);
        await tab.locator('[data-choice]').nth(0).click();
        await tab.locator('[data-choice]').nth(1).click();
        await tab.waitForTimeout(400);
        await tab.screenshot({ path: join(out, `${width}-${theme}-p4.png`) });
        await context.close();
      }
  });
});
