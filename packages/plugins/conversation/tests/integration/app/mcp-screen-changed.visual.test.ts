import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import type { Browser } from 'playwright-core';
import { cells, sharedChromium } from '@ferretry/app/testing/browser';
import { mcpScreenStyles } from './support/mcp-screen-styles.ts';
import { mcpAppSceneBytes } from './support/mcp-app-scene-fixture.ts';
import { mcpScreenTheme } from './support/mcp-screen-theme.ts';

/**
 * THE SAMPLE. The default run draws ONE phone-light and ONE desktop-dark cell (every STATE below runs in both); the nightly
 * grid (FY_VISUAL_GRID=full) draws every width in both schemes.
 */
type Sized = number | { readonly width: number } | { readonly viewport: { readonly width: number } };
const widthOf = (entry: Sized): number =>
  typeof entry === 'number' ? entry : 'width' in entry ? entry.width : entry.viewport.width;
const sampleGrid = (entries: readonly Sized[]) =>
  cells(entries.flatMap(entry => (['light', 'dark'] as const).map(scheme => ({ width: widthOf(entry), scheme }))));
const sampledEntries = <Entry extends Sized>(entries: readonly Entry[]): readonly Entry[] => {
  const picked = sampleGrid(entries);
  return entries.filter(entry => picked.some(cell => cell.width === widthOf(entry)));
};
const schemesAt = (entries: readonly Sized[], entry: Sized): readonly ('light' | 'dark')[] =>
  sampleGrid(entries)
    .filter(cell => cell.width === widthOf(entry))
    .map(cell => cell.scheme);
const asStudio = (schemes: readonly ('light' | 'dark')[]) => schemes.map(scheme => `studio-${scheme}` as const);

setDefaultTimeout(60_000);
let browser: Browser;
let server: ReturnType<typeof Bun.serve> | undefined;
const pictures = process.env.FY_MCP_SCREENS_SHOTS_DIR ?? '';
beforeAll(async () => {
  browser = await sharedChromium();
  const css = await mcpScreenStyles();
  const js = await mcpAppSceneBytes();
  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><main class="mx-auto max-w-4xl p-panel"><h1 class="text-title">Charts</h1><div id="root"></div></main><script type="module" src="/scene.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/scene.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(html, { headers: { 'content-type': 'text/html' } }),
  });
  if (pictures !== '') await mkdir(pictures, { recursive: true });
}, 240_000);
afterAll(() => {
  server?.stop(true);
});

for (const width of sampledEntries([390, 1280]))
  for (const theme of asStudio(schemesAt([390, 1280], width)))
    test(`a changed screen keeps text and its review link at ${width} in ${theme}`, async () => {
      const context = await browser.newContext({
        viewport: { width, height: 900 },
        colorScheme: theme.endsWith('dark') ? 'dark' : 'light',
      });
      const page = await context.newPage();
      try {
        await page.goto(server?.url.origin ?? '');
        await mcpScreenTheme(page, theme);
        expect(
          await page.locator('main').evaluate(node => parseFloat(getComputedStyle(node).paddingLeft)),
        ).toBeGreaterThan(0);
        const html = '<p>Chart</p>';
        const app = {
          server: 'charts',
          tool: 'chart',
          resourceUri: 'ui://charts',
          bytes: html.length,
          sha256: createHash('sha256').update(html).digest('hex'),
        };
        await page.evaluate(
          ({ app, html }) => {
            window.__mcp.mount({
              app,
              html,
              refusal: 'This screen is not the one you approved.',
              reviewHref: '/d/fixture/settings/mcp',
              resultText: 'Revenue is 42. The text answer stays available.',
            });
          },
          { app, html },
        );
        await page.locator('[data-mcp-screen-review-link]').waitFor();
        expect(
          await page.locator('[data-mcp-screen-review-link]').evaluate(node => getComputedStyle(node).borderTopColor),
        ).not.toBe('rgba(0, 0, 0, 0)');
        expect(
          await page
            .locator('[data-mcp-screen-review-link]')
            .evaluate(node => parseFloat(getComputedStyle(node).borderTopWidth)),
        ).toBeGreaterThan(0);
        expect(await page.locator('[data-mcp-app-note]').textContent()).toBe(
          'This screen is not the one you approved.',
        );
        expect(await page.locator('body').textContent()).toContain('Revenue is 42');
        expect(await page.locator('iframe').count()).toBe(0);
        // A phone needs a full tap target; a desktop keeps the compact button.
        const height = await page
          .locator('[data-mcp-screen-review-link]')
          .evaluate(node => node.getBoundingClientRect().height);
        if (width === 390) expect(height).toBeGreaterThanOrEqual(44);
        else expect(height).toBeLessThan(44);
        if (width === 1280)
          expect(
            await page.locator('[data-mcp-screen-review-link]').evaluate(node => node.getBoundingClientRect().width),
          ).toBeLessThan(300);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        if (pictures !== '')
          await page.screenshot({ path: join(pictures, `screens-changed-${width}-${theme}.png`), fullPage: true });
      } finally {
        await context.close();
      }
    });
