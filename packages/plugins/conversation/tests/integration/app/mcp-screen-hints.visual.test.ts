import { beforeAll, afterAll, expect, setDefaultTimeout, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { cells, sharedChromium } from '@ferretry/app/testing/browser';
import { logRow } from '../../support/chat-log-rows.ts';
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
let server: ReturnType<typeof Bun.serve>;
const pictures = process.env.FY_MCP_SCREENS_SHOTS_DIR ?? '';
const html = '<h1>Chart</h1>';
const ref = {
  server: 'chart',
  tool: 'show',
  resourceUri: 'ui://chart',
  sha256: createHash('sha256').update(html).digest('hex'),
  bytes: html.length,
};
const log = [
  logRow(1, 'tool-call', '{}', { tool: { id: 'screen-review', name: 'chart__show' } }),
  logRow(2, 'tool-result', 'Revenue is 42. The text answer stays available.', {
    tool: { id: 'screen-review', name: 'chart__show' },
  }),
  {
    ...logRow(3, 'tool-result', '', { tool: { id: 'screen-review', name: 'chart__show' }, app: ref }),
    text: undefined,
  },
];
beforeAll(async () => {
  browser = await sharedChromium();
  const [css, js] = await Promise.all([mcpScreenStyles(), mcpAppSceneBytes('mcp-app-mount-scene')]);
  const page = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><main class="mx-auto max-w-4xl p-panel"><h1 class="text-title">Charts</h1><div id="root"></div></main><script type="module" src="/scene.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/scene.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(page, { headers: { 'content-type': 'text/html' } }),
  });
  if (pictures !== '') await mkdir(pictures, { recursive: true });
}, 240_000);
afterAll(() => server?.stop(true));

for (const width of sampledEntries([390, 1280]))
  for (const theme of asStudio(schemesAt([390, 1280], width)))
    for (const view of ['unreviewed', 'off'])
      test(`screen ${view} keeps its text at ${width} in ${theme}`, async () => {
        const context = await browser.newContext({
          viewport: { width, height: 900 },
          colorScheme: theme.endsWith('dark') ? 'dark' : 'light',
        });
        const page = await context.newPage();
        try {
          await page.goto(server.url.origin);
          await mcpScreenTheme(page, theme);
          expect(
            await page.locator('main').evaluate(node => parseFloat(getComputedStyle(node).paddingLeft)),
          ).toBeGreaterThan(0);
          await page.waitForFunction(() => '__mount' in window);
          await page.evaluate(
            ({ log, html, view }) => {
              window.__mount.show({
                log,
                html,
                screensOn: false,
                unreviewed: view === 'unreviewed',
              });
            },
            { log, html, view },
          );
          if (view !== 'off') {
            await page.locator('[data-mcp-screen-hint]').waitFor();
            expect(await page.locator('[data-mcp-screen-hint]').count()).toBe(1);
            expect(await page.locator('[data-mcp-screen-hint]').textContent()).toContain('This tool has a screen.');
            expect(await page.locator('[data-mcp-screen-review-link]').getAttribute('href')).toBe(
              '/d/daemon-1/settings/mcp?ferretId=ferret-1&server=chart',
            );
          } else {
            await page.waitForFunction(() =>
              window.__mount.calls.some(call => call.key === 'GET /v1/mcp/screens/status'),
            );
            expect(await page.locator('[data-mcp-screen-hint]').count()).toBe(0);
          }
          await page.locator('.kt-chrome > button').first().click();
          expect(await page.locator('body').textContent()).toContain('Revenue is 42');
          expect(await page.locator('iframe').count()).toBe(0);
          expect(await page.evaluate(() => window.__mount.calls.some(call => call.key.includes('/apps/')))).toBe(false);
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
          if (pictures !== '')
            await page.screenshot({
              path: join(pictures, `screens-hint-${view}-${width}-${theme}.png`),
              fullPage: true,
            });
        } finally {
          await context.close();
        }
      });
