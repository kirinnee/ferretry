/** THROWAWAY: pictures of the project page. Writes PNGs into $FY_PIC_DIR. */
import { afterAll, beforeAll, describe, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(240_000);
const packageRoot = import.meta.dir;
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;
const out = process.env.FY_PIC_DIR ?? '/tmp/pics';

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'zz-pics-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/project-page-scene.tsx'],
    {
      cwd: packageRoot,
      stderr: 'pipe',
      stdout: 'pipe',
    },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      if (new URL(request.url).pathname === '/app.js')
        return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      return new Response(page, { headers: { 'content-type': 'text/html' } });
    },
  });
  browser = await sharedChromium();
  await mkdir(out, { recursive: true });
}, 240_000);
afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const SHOTS = [
  { name: 'short-name', query: 'tab=overview&name=Fern' },
  { name: 'long-name', query: 'tab=overview&name=Harbour%20timetable' },
  { name: 'seven-letters', query: 'tab=overview&name=Meadows' },
];
describe('pictures', () => {
  it('takes them', async () => {
    const origin = server?.url.origin ?? '';
    for (const [width, height] of [
      [390, 900],
      [1280, 800],
    ] as const) {
      for (const mode of ['light'] as const) {
        const context = await browser.newContext({
          viewport: { width, height },
          colorScheme: mode,
          deviceScaleFactor: 1,
          ...(width < 500 ? { hasTouch: true, isMobile: true } : {}),
        });
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const tab = await context.newPage();
        const errors: string[] = [];
        tab.on('pageerror', error => errors.push(error.message));
        tab.on('console', message => {
          if (message.type() === 'error') errors.push(message.text());
        });
        for (const shot of SHOTS) {
          await tab.goto(`${origin}/?theme=studio-${mode}&${shot.query}`);
          await tab
            .waitForSelector('[role="tablist"], [data-project-detail]', { timeout: 20_000 })
            .catch(() => undefined);
          await tab.waitForTimeout(2500);
          await tab.screenshot({ path: join(out, `${shot.name}-${width}-${mode}.png`), fullPage: true });
        }
        process.stdout.write(`PIC ${width} ${mode} errors: ${JSON.stringify(errors.slice(0, 5))}\n`);
        await context.close();
      }
    }
  });
});
