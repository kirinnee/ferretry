/** THROWAWAY picture test (never committed to the PR). */
import { afterAll, beforeAll, describe, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
setDefaultTimeout(120_000);
const packageRoot = import.meta.dir;
let browser: Browser; let directory = ''; let server: ReturnType<typeof Bun.serve> | undefined;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'pv-overview-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/overview-scene.tsx'], { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`scene did not build:\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8'); const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: r => (new URL(r.url).pathname === '/app.js' ? new Response(js, { headers: { 'content-type': 'text/javascript' } }) : new Response(page, { headers: { 'content-type': 'text/html' } })) });
  browser = await sharedChromium();
}, 240_000);
afterAll(async () => { server?.stop(true); if (directory !== '') await rm(directory, { force: true, recursive: true }); });
const SIZES = [{ n: '390', width: 390, height: 844, mobile: true }, { n: '1280', width: 1280, height: 720, mobile: false }] as const;
describe('overview pictures', () => {
  it('takes them', async () => {
    const out = process.env.FY_PV_SHOTS_DIR ?? '/tmp/pv-shots';
    await mkdir(out, { recursive: true });
    const origin = server?.url.origin ?? '';
    for (const mode of ['dark', 'light'] as const)
      for (const size of SIZES)
        for (const q of ['repos=3&prs=12', 'repos=1&prs=4', 'repos=10&prs=200'])
          for (const full of [false, true]) {
          const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, colorScheme: mode, deviceScaleFactor: 1, hasTouch: size.mobile, isMobile: size.mobile });
          await context.route('**/*', async route => (new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort()));
          const tab = await context.newPage();
          await tab.goto(`${origin}/?theme=studio-${mode}&${q}&tab=overview&full=${full ? '1' : '0'}`);
          await tab.waitForSelector('[data-project-overview]', { timeout: 20_000 });
          await tab.waitForTimeout(800);
          if (full) {
            const height = await tab.evaluate(() => (document.querySelector('[data-project-detail]') as HTMLElement).scrollHeight);
            await tab.setViewportSize({ width: size.width, height: Math.max(size.height, height + 8) });
            await tab.waitForTimeout(400);
          }
          const stem = join(out, `overview-${mode}-${size.n}-${q.split('&')[0]}`);
          await tab.screenshot({ path: `${stem}-${full ? 'full' : 'fold'}.jpg`, type: 'jpeg', quality: 80, fullPage: false });
          await context.close();
        }
  });
});
