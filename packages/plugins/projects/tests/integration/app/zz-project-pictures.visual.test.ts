import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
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
  directory = await mkdtemp(join(tmpdir(), 'zz-project-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/project-page-scene.tsx'], { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`scene: ${stderr}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: request => new URL(request.url).pathname === '/app.js' ? new Response(js, { headers: { 'content-type': 'text/javascript' } }) : new Response(page, { headers: { 'content-type': 'text/html' } }) });
  browser = await sharedChromium();
}, 180_000);
afterAll(async () => { server?.stop(true); if (directory !== '') await rm(directory, { force: true, recursive: true }); });
describe('project pictures', () => {
  for (const [width, height] of [[390, 844], [1440, 900]] as const)
    it(`${width}`, async () => {
      const context = await browser.newContext({ viewport: { width, height }, colorScheme: 'dark', deviceScaleFactor: width < 600 ? 2 : 1, hasTouch: width < 600, isMobile: width < 600 });
      const origin = server?.url.origin ?? '';
      await context.route('**/*', async route => new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort());
      const tab = await context.newPage();
      await tab.goto(`${origin}/?theme=watercolour-dark&style=paint&tab=board`);
      await tab.waitForSelector('[data-project-tabpanel="board"] section', { timeout: 30_000 });
      await tab.waitForTimeout(1500);
      const dir = process.env.FY_ZZ_PICS_SHOTS_DIR ?? '';
      if (dir !== '') { await mkdir(dir, { recursive: true }); await tab.screenshot({ path: join(dir, `${width}-project.png`) }); }
      await context.close();
      expect(true).toBe(true);
    });
});
