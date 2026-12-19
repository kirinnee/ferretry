/**
 * SETTINGS › CONNECTION IN A REAL BROWSER over fake data (`fixtures/connection-settings-scene.tsx`): the tab shows the
 * live connection figures for the machine, and nothing scrolls sideways at phone width.
 *
 * Set `FY_CONNECTION_SETTINGS_SHOTS_DIR` to keep the pictures (1280 and 390, light and dark; `before-` is the tab with no
 * stats source, `after-` with it).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(90_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_CONNECTION_SETTINGS_SHOTS_DIR ?? '';

let browser: Awaited<ReturnType<typeof sharedChromium>>;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-connection-settings-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/connection-settings-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the connection-settings scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html, body, #root { height: 100%; margin: 0; }</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(page, { headers: { 'content-type': 'text/html' } }),
  });
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 480_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 900, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;
const THEMES = ['studio-light', 'studio-dark'] as const;

describe('Settings › Connection', () => {
  for (const viewport of VIEWPORTS)
    for (const theme of THEMES)
      it(`shows the live connection figures (${viewport.name}, ${theme})`, async () => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          deviceScaleFactor: viewport.phone ? 2 : 1,
          hasTouch: viewport.phone,
          isMobile: viewport.phone,
        });
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const tab = await context.newPage();
        const noSideScroll = async () =>
          expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        try {
          await tab.goto(`${origin}/?theme=${theme}&stats=off`);
          await tab.locator('[data-connection-preference]').waitFor({ state: 'visible' });
          expect(await tab.locator('[data-connection-stats]').count()).toBe(0);
          if (shotsDir !== '')
            await tab.screenshot({ path: join(shotsDir, `before-settings-${viewport.name}-${theme}.png`) });

          await tab.goto(`${origin}/?theme=${theme}`);
          const block = tab.locator('[data-connection-preference] [data-connection-stats]');
          await block.waitFor({ state: 'visible' });
          const read = async (id: string) => await block.locator(`[data-stat="${id}"] dd`).innerText();
          expect(await read('carrier')).toBe('Relay');
          expect(await read('ping')).toMatch(/^\d+ ms$/u);
          expect(await read('missed')).toBe('4%');
          expect(await read('in')).toBe('3.8 KB/s');
          await noSideScroll();
          if (shotsDir !== '')
            await tab.screenshot({ path: join(shotsDir, `after-settings-${viewport.name}-${theme}.png`) });
        } finally {
          await context.close();
        }
      });
});
