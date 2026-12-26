/**
 * The tools line on a computer's first page, in a real browser over a fake machine (`fixtures/tools-line-scene.tsx`): tmux missing,
 * tmux + git + Chrome missing, nothing missing. 390 and 1280, light and dark. Draws a picture of each into FY_TOOLS_LINE_SHOTS_DIR.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_TOOLS_LINE_SHOTS_DIR ?? '';
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-tools-line-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', resolve(packageRoot, 'fixtures/tools-line-scene.tsx')],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the tools line scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (path.endsWith('.html') && path !== '/') return new Response('not found', { status: 404 });
      return new Response(page, { headers: { 'content-type': 'text/html' } });
    },
  });
  browser = await sharedChromium();
}, 180_000);
afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VARIANTS = [
  { name: '390-light', width: 390, height: 844, phone: true, scheme: 'light' },
  { name: '390-dark', width: 390, height: 844, phone: true, scheme: 'dark' },
  { name: '1280-light', width: 1280, height: 800, phone: false, scheme: 'light' },
  { name: '1280-dark', width: 1280, height: 800, phone: false, scheme: 'dark' },
] as const;

describe('the tools line on the first page', () => {
  for (const scene of ['tmux', 'all', 'here'] as const) {
    for (const variant of VARIANTS) {
      it(`${scene} at ${variant.name}`, async () => {
        const context = await browser.newContext({
          viewport: { width: variant.width, height: variant.height },
          colorScheme: variant.scheme,
          hasTouch: variant.phone,
          isMobile: variant.phone,
          deviceScaleFactor: variant.phone ? 2 : 1,
        });
        const tab = await context.newPage();
        await tab.goto(`${server?.url.origin ?? ''}/?theme=studio-${variant.scheme}&scene=${scene}`);
        // Home has answered when its "Needs you" settled: either the line is there, or it says nothing needs the person.
        await tab.waitForFunction(
          () => /No ferret can start yet|Nothing needs you/u.test(document.body.innerText),
          undefined,
          { timeout: 30_000 },
        );
        await tab.evaluate(async () => await document.fonts.ready);
        const said = await tab.evaluate(() => document.body.innerText);
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `tools-line-${scene}-${variant.name}.jpg`), type: 'jpeg', quality: 70 });
        if (scene === 'here') expect(said).not.toContain('No ferret can start yet');
        else expect(said).toContain('No ferret can start yet: tmux is missing.');
        if (scene === 'all') expect(said).toContain('git and Google Chrome are missing too.');
        if (scene === 'tmux') expect(said).not.toContain('missing too');
        const box = await tab.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }));
        expect(box.scroll).toBeLessThanOrEqual(box.inner);
        await context.close();
      });
    }
  }
});
