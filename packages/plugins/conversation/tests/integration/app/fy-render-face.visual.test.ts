/**
 * The preview of a face in the chat (piece 7), over the shipped `FyRenderBlock` in a real browser: the three starters at phone and laptop
 * width, light and dark. What it holds true: the preview stands, ONLY a press on our "Use this look" uses the face (a plain draw uses
 * nothing), no page error, and nothing scrolls sideways. `FY_FACE_SHOTS_DIR=<folder>` keeps a picture of each cell there.
 */
import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { sharedChromium } from '@ferretry/app/testing/browser';
import type { Browser } from 'playwright-core';
import { fyRenderIntegrationFixture } from './support/fy-render-integration-fixture.ts';

setDefaultTimeout(90_000);

const STARTERS = resolve(import.meta.dir, '../../../../../app/src/face/kit/starters');
const SHOTS = process.env.FY_FACE_SHOTS_DIR;

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
const starters: Record<string, string> = {};

/** A JSON text safe inside an inline script: a `<` can never open a tag. */
const safeJson = (value: unknown): string => JSON.stringify(value).replace(/</gu, '\\u003c');

beforeAll(async () => {
  browser = await sharedChromium();
  for (const name of ['single', 'today', 'garden']) starters[name] = await readFile(join(STARTERS, `${name}.html`), 'utf8');
  const fixture = await fyRenderIntegrationFixture();
  const answer = (body: string, type: string): Response =>
    new Response(body, { headers: { 'content-type': `${type}; charset=utf-8` } });
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const url = new URL(request.url);
      if (url.pathname === '/fy-render-sandbox.html')
        return new Response(fixture.shell, {
          headers: {
            'content-security-policy': "frame-ancestors 'self'; sandbox allow-scripts",
            'content-type': 'text/html; charset=utf-8',
          },
        });
      if (url.pathname === '/fy-render-mermaid.js') return answer(fixture.mermaid, 'text/javascript');
      if (url.pathname === '/fy-render-lottie.js') return answer(fixture.lottie, 'text/javascript');
      if (url.pathname === '/app.js') return answer(fixture.appJs, 'text/javascript');
      if (url.pathname === '/app.css') return answer(fixture.appCss, 'text/css');
      if (url.pathname === '/')
        return answer(
          `<!doctype html><html lang="en" data-theme="studio-light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script>window.fyFaceFile=${safeJson(starters[url.searchParams.get('starter') ?? 'single'] ?? '')}</script><script type="module" src="/app.js"></script></body></html>`,
          'text/html',
        );
      return new Response('not here', { status: 404 });
    },
  });
}, 180_000);

afterAll(async () => {
  await server?.stop(true);
});

const CELLS = [
  { width: 390, height: 844, scheme: 'light' },
  { width: 390, height: 520, scheme: 'dark' },
  { width: 1280, height: 800, scheme: 'light' },
  { width: 1280, height: 800, scheme: 'dark' },
] as const;

for (const starter of ['single', 'today', 'garden'] as const)
  for (const cell of CELLS)
    it(`previews the ${starter} look at ${cell.width} px, ${cell.scheme}`, async () => {
      const context = await browser.newContext({
        viewport: { width: cell.width, height: cell.height },
        colorScheme: cell.scheme,
        deviceScaleFactor: 1,
      });
      try {
        const page = await context.newPage();
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(`${server.url.origin}/?case=face&starter=${starter}&theme=studio-${cell.scheme}`);
        await page.waitForSelector('[data-fy-face="true"]', { timeout: 40_000 });
        await page.waitForSelector('iframe', { timeout: 40_000 });
        // Let the made-up world arrive and draw once or twice.
        await page.waitForTimeout(2_500);
        // Drawn is not used: only a press on our own button counts.
        expect(await page.evaluate(() => (window as unknown as { fyFaceCalls: string[] }).fyFaceCalls)).toEqual([]);
        if (SHOTS !== undefined) {
          await mkdir(SHOTS, { recursive: true });
          await page.screenshot({ path: join(SHOTS, `${starter}-${cell.width}-${cell.scheme}.png`), fullPage: true });
        }
        const use = page.getByRole('button', { name: 'Use this look' });
        await use.click();
        const calls = await page.evaluate(() => (window as unknown as { fyFaceCalls: string[] }).fyFaceCalls);
        expect(calls.length).toBe(1);
        expect(calls[0]).toMatch(/^use:\d+$/u);
        expect(errors).toEqual([]);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
        ).toBeLessThanOrEqual(0);
      } finally {
        await context.close();
      }
    });
