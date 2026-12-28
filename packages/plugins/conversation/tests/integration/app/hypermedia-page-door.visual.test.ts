/**
 * A TOPIC TAB OR AGENDA TAB DRAWS A DIAGRAM, A CHART AND AN SVG, in real Chromium on a phone (390, light), through the narrower
 * page door, and leaves a scripted `html` block, an https picture, a map and a task pointer as code. The scene
 * (`fixtures/hypermedia-page-door-scene.tsx`) is Conversation's view with `illustrations` over a reference surface with no door.
 * Claims: the mermaid fence is an `<img src="data:image/svg+xml…">` made by the sandbox frame, the chart is a canvas, the svg an
 * image; NO interactive `html` frame is started; the https address is never asked for; no console error; nothing scrolls sideways.
 * This is a component scene in a real browser, NOT the built app (see the READY line).
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import { fyRenderIntegrationFixture } from './support/fy-render-integration-fixture.ts';

const packageRoot = import.meta.dir;
const SCENE_CSS = `html, body, #root { margin: 0; } .scene-chat { box-sizing: border-box; padding: 12px; }`;

const durianCss = async (): Promise<string> => {
  const root = dirname(
    createRequire(join(packageRoot, '../../../package.json')).resolve('durian-hypermedia/package.json'),
  );
  const { buildCss } = (await import(join(root, 'scripts/build-css.ts'))) as { buildCss: () => string };
  return buildCss();
};

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

const build = async (): Promise<{ readonly css: string; readonly js: string }> => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-hypermedia-page-door-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/hypermedia-page-door-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the page door scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  return { css: await readFile(manifest.css, 'utf8'), js: await readFile(manifest.js, 'utf8') };
};

beforeAll(async () => {
  browser = await sharedChromium();
  const [{ css, js }, durian, fixture] = await Promise.all([build(), durianCss(), fyRenderIntegrationFixture()]);
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${durian}</style><style>${SCENE_CSS}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  const sandbox = { 'content-security-policy': "frame-ancestors 'self'; sandbox allow-scripts" };
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (path === '/fy-render-sandbox.html')
        return new Response(fixture.shell, { headers: { ...sandbox, 'content-type': 'text/html; charset=utf-8' } });
      if (path === '/fy-render-html.html')
        return new Response(fixture.html, { headers: { ...sandbox, 'content-type': 'text/html; charset=utf-8' } });
      if (path === '/fy-render-mermaid.js')
        return new Response(fixture.mermaid, { headers: { 'content-type': 'text/javascript' } });
      if (path === '/') return new Response(page, { headers: { 'content-type': 'text/html' } });
      return new Response('not here', { status: 404 });
    },
  });
}, 300_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

describe('a page that asks to draw illustrations, in a browser', () => {
  it('draws the diagram, the chart and the svg, and leaves the four closed doors as code', async () => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 2_400 },
      colorScheme: 'light',
      deviceScaleFactor: 2,
      hasTouch: true,
      isMobile: true,
    });
    const origin = server?.url.origin ?? '';
    const foreign: string[] = [];
    await context.route('**/*', async route => {
      const url = route.request().url();
      if (new URL(url).origin === origin || url.startsWith('data:') || url.startsWith('blob:'))
        return await route.continue();
      foreign.push(url);
      return await route.abort();
    });
    const tab = await context.newPage();
    const errors: string[] = [];
    tab.on('pageerror', error => errors.push(error.message));
    tab.on('console', message => {
      if (message.type() === 'error') errors.push(message.text());
    });
    try {
      await tab.goto(`${origin}/?theme=studio-light`);
      await tab.waitForSelector('.dh-doc [data-fy-render-type="svg"] img', { timeout: 30_000 });
      await tab.waitForSelector('.dh-doc [data-fy-render-type="mermaid"] img[src^="data:image/svg+xml"]', {
        timeout: 60_000,
      });
      await tab.waitForSelector('.dh-doc [data-fy-render-type="chart"] canvas', { timeout: 30_000 });
      await tab.waitForTimeout(500);
      const seen = await tab.evaluate(() => {
        const doc = document.querySelector('.dh-doc') as HTMLElement;
        return {
          htmlFrames: doc.querySelectorAll('iframe[data-fy-render-frame="html"]').length,
          drawnTypes: [...doc.querySelectorAll('[data-fy-render-type]')]
            .map(box => box.getAttribute('data-fy-render-type'))
            .sort(),
          code: doc.textContent ?? '',
          sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      expect(seen.htmlFrames).toBe(0);
      expect(seen.drawnTypes).toEqual(['chart', 'mermaid', 'svg']);
      expect(seen.code).toContain('src: https://tracker.invalid/p.png');
      expect(seen.code).toContain('type: map');
      expect(seen.code).toContain('type: task');
      expect(seen.sideways).toBeLessThanOrEqual(0);
      expect(foreign).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 120_000);
});
