/**
 * A PLUGIN'S CHANGE OF A MESSAGE, in real Chromium on the build a page is given: the REAL `Transcript` over eight messages, one
 * plugin registered for `ferret-message` (`../../perf/app/hypermedia/fixtures/plugin-text-scene.tsx`, `?rows=8`). Prose is drawn
 * as the plugin made it (here upper case) with the app's one "Changed by notes" line under it; code and links are as written; no sideways scroll.
 *
 * Set `FY_PLUGIN_TEXT_SHOTS_DIR` to keep `<viewport>-<theme>.jpg` (1280 and 390, light and dark).
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Browser } from 'playwright-core';
import { sharedChromium } from '@ferretry/app/testing/browser';
import { buildViteScene, type ViteScene } from '../../support/vite-scene.ts';
import { fyRenderIntegrationFixture } from './support/fy-render-integration-fixture.ts';

const shotsDir = process.env.FY_PLUGIN_TEXT_SHOTS_DIR ?? '';
const SCENE_CSS = `
  html, body, #root { height: 100%; margin: 0; }
  .scene-chat { box-sizing: border-box; display: flex; flex-direction: column; inset: 0; position: fixed; }
  .scene-chat .fy-chat-log { flex: 1 1 0; }
`;
const TYPES: Readonly<Record<string, string>> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
};

let browser: Browser;
let scene: ViteScene;
let server: ReturnType<typeof Bun.serve> | undefined;
let origin = '';

beforeAll(async () => {
  browser = await sharedChromium();
  const headers = await readFile(resolve(import.meta.dir, '../../../../../app/public/_headers'), 'utf8');
  const policy =
    headers
      .split('\n')
      .find(line => line.trim().startsWith('Content-Security-Policy:'))
      ?.trim()
      .slice('Content-Security-Policy:'.length)
      .trim() ?? '';
  scene = await buildViteScene({
    entry: resolve(import.meta.dir, '../../perf/app/hypermedia/fixtures/plugin-text-vite-scene.tsx'),
    runs: 'plugin-text-scene.tsx',
  });
  const fixture = await fyRenderIntegrationFixture();
  const css = `${fixture.appCss}\n${SCENE_CSS}`;
  const sheets = scene.styles.map(name => `<link rel="stylesheet" href="/${name}">`).join('');
  const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css">${sheets}</head><body class="bg-bg text-fg"><div id="root"></div>${scene.scripts.map(name => `<script type="module" src="/${name}"></script>`).join('')}</body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      const secured = (body: string | Blob, type: string): Response =>
        new Response(body, { headers: { 'content-security-policy': policy, 'content-type': type } });
      if (path === '/') return secured(page, 'text/html; charset=utf-8');
      if (path === '/app.css') return secured(css, TYPES['.css'] ?? '');
      const built = scene.files.get(path.slice(1));
      return built === undefined
        ? new Response('not here', { status: 404 })
        : secured(built, TYPES[path.slice(path.lastIndexOf('.'))] ?? 'application/octet-stream');
    },
  });
  origin = `http://127.0.0.1:${server.port}`;
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 280_000);

afterAll(async () => {
  await server?.stop(true);
});

const VARIANTS = [
  { name: '1280-light', width: 1_280, height: 800, phone: false, scheme: 'light' },
  { name: '1280-dark', width: 1_280, height: 800, phone: false, scheme: 'dark' },
  { name: '390-light', width: 390, height: 844, phone: true, scheme: 'light' },
  { name: '390-dark', width: 390, height: 844, phone: true, scheme: 'dark' },
] as const;

describe("an open notice whose description a plugin changed (the agenda's agenda-text)", () => {
  for (const variant of VARIANTS) {
    it(`${variant.name}: the description is the plugin's, marked, with the notice's own button unchanged`, async () => {
      const context = await browser.newContext({
        serviceWorkers: 'block',
        viewport: { width: variant.width, height: variant.height },
        deviceScaleFactor: variant.phone ? 2 : 1,
        hasTouch: variant.phone,
        isMobile: variant.phone,
        colorScheme: variant.scheme,
      });
      const tab = await context.newPage();
      await tab.goto(`${origin}/?scene=notice&theme=studio-${variant.scheme}`);
      await tab.waitForSelector('[data-plugin-processed]', { timeout: 30_000 });
      await tab.waitForTimeout(500);
      const state = await tab.evaluate(() => ({
        mark: document.querySelector('[data-plugin-mark]')?.textContent,
        title: document.querySelector('h1')?.textContent,
        button: document.querySelector('button')?.textContent,
        prose: document.querySelector('[data-plugin-processed]')?.textContent ?? '',
        sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      }));
      expect(state.mark).toBe('Changed by notes');
      expect(state.title).toBe('The build finished');
      expect(state.button).toBe('Got it');
      expect(state.prose).toContain('NIGHTLY');
      expect(state.sideways).toBeLessThanOrEqual(0);
      if (shotsDir !== '')
        await tab.screenshot({ path: join(shotsDir, `notice-${variant.name}.jpg`), quality: 60, type: 'jpeg' });
      await context.close();
    }, 120_000);
  }
});

describe('a message a plugin changed', () => {
  for (const variant of VARIANTS) {
    it(`${variant.name}: prose is the plugin's, marked with its name; code and links are as written; nothing scrolls sideways`, async () => {
      const context = await browser.newContext({
        serviceWorkers: 'block',
        viewport: { width: variant.width, height: variant.height },
        deviceScaleFactor: variant.phone ? 2 : 1,
        hasTouch: variant.phone,
        isMobile: variant.phone,
        colorScheme: variant.scheme,
      });
      const tab = await context.newPage();
      await tab.goto(`${origin}/?rows=8&theme=studio-${variant.scheme}`);
      await tab.waitForSelector('[data-plugin-processed]', { timeout: 30_000 });
      await tab.waitForTimeout(500);
      const state = await tab.evaluate(() => ({
        mark: document.querySelector('[data-plugin-mark]')?.textContent,
        by: document.querySelector('[data-plugin-processed]')?.getAttribute('data-plugin-processed'),
        prose: document.querySelector('[data-plugin-processed]')?.textContent ?? '',
        code: document.querySelector('.dh-doc pre')?.textContent ?? '',
        link: document.querySelector('.dh-doc a[href^="https://example.com"]')?.textContent ?? '',
        sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      }));
      expect(state.mark).toBe('Changed by notes');
      expect(state.by).toBe('notes');
      expect(state.prose).toContain('MESSAGE');
      expect(state.code).toContain('const row =');
      expect(state.link).toBe('link');
      expect(state.sideways).toBeLessThanOrEqual(0);
      if (shotsDir !== '')
        await tab.screenshot({ path: join(shotsDir, `${variant.name}.jpg`), quality: 60, type: 'jpeg' });
      await context.close();
    }, 120_000);
  }
});
