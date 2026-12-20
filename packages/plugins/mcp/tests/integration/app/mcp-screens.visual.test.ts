import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;
const pictures = process.env.FY_MCP_SCREENS_SHOTS_DIR ?? '';
const run = async (args: string[]): Promise<Record<string, string>> => {
  const child = Bun.spawn([process.execPath, ...args], { cwd: import.meta.dir, stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`The private screen fixture did not build: ${stderr}\n${stdout}`);
  return JSON.parse(stdout.trim().split('\n').at(-1) as string);
};
beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'fy-screen-review-'));
  // Use the app's build CLI boundary, as Conversation's render fixture loader does.
  const built = await run([
    new URL('../../../../../app/scripts/build-fy-render-integration-fixture.ts', import.meta.url).pathname,
    '--out',
    directory,
    '--scene',
    new URL('./fixtures/mcp-screens-scene.tsx', import.meta.url).pathname,
  ]);
  const styled = await run([
    sceneBuilder,
    '--out',
    join(directory, 'styled'),
    '--entry',
    new URL('./fixtures/mcp-screens-scene.tsx', import.meta.url).pathname,
  ]);
  const [css, js, frame] = await Promise.all([
    readFile(styled.css as string, 'utf8'),
    readFile(styled.js as string, 'utf8'),
    readFile(built.mcpApp as string, 'utf8'),
  ]);
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (path === '/mcp-app.html')
        return new Response(frame, {
          headers: {
            'content-type': 'text/html',
            'content-security-policy': "frame-ancestors 'self'; sandbox allow-scripts",
          },
        });
      return new Response(page, { headers: { 'content-type': 'text/html' } });
    },
  });
  if (pictures !== '') await mkdir(pictures, { recursive: true });
}, 240_000);
afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { recursive: true, force: true });
});

for (const width of [390, 1280])
  for (const theme of ['studio-light', 'studio-dark'])
    for (const view of ['review', 'refused', 'approved'])
      test(`screen ${view} at ${width} in ${theme}`, async () => {
        const context = await browser.newContext({
          viewport: { width, height: 1000 },
          colorScheme: theme.endsWith('dark') ? 'dark' : 'light',
        });
        const page = await context.newPage();
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        try {
          await page.goto(`${server?.url.origin}/?theme=${theme}&view=${view}`);
          expect(await page.locator('main').evaluate(node => getComputedStyle(node).display)).toBe('flex');
          expect(
            await page
              .getByRole('button', { name: 'Review screens', exact: true })
              .evaluate(node => parseFloat(getComputedStyle(node).borderTopWidth)),
          ).toBeGreaterThan(0);
          expect(
            await page
              .getByRole('button', { name: 'Review screens', exact: true })
              .evaluate(node => getComputedStyle(node).borderTopColor),
          ).not.toBe('rgba(0, 0, 0, 0)');
          if (view === 'review' || view === 'refused') {
            await page.getByRole('button', { name: 'Review screens', exact: true }).click();
            await page.locator('[data-mcp-screens-review]').waitFor();
            if (view === 'review') {
              expect(await page.locator('[data-mcp-screen-preview]').count()).toBe(1);
              expect(await page.locator('iframe').getAttribute('sandbox')).toBe('allow-scripts');
              await page.frameLocator('iframe').locator('body[data-initialized="yes"]').waitFor();
              await page.getByText('Show full text', { exact: true }).click();
              expect(await page.locator('pre').textContent()).toContain('No data connected');
              expect(
                await page.evaluate(() =>
                  (window as unknown as { __screenReview: { calls: { route: string }[] } }).__screenReview.calls.some(
                    call => call.route.includes('/apps/'),
                  ),
                ),
              ).toBe(false);
            } else {
              expect(await page.locator('iframe').count()).toBe(0);
              expect(await page.getByRole('button', { name: 'Allow this screen and turn on' }).isDisabled()).toBe(true);
              expect(await page.locator('[role="alert"]').textContent()).toContain('loads scripts');
            }
          } else if (view === 'approved') {
            const toggle = page.locator('[data-mcp-server-screens-switch]');
            await page.waitForFunction(
              () => document.querySelector<HTMLInputElement>('[data-mcp-server-screens-switch]')?.disabled === false,
            );
            expect(await toggle.isChecked()).toBe(false);
            await toggle.click();
            await page.waitForFunction(
              () => document.querySelector<HTMLInputElement>('[data-mcp-server-screens-switch]')?.checked === true,
            );
            expect(await toggle.isChecked()).toBe(true);
          }
          if (width === 390) {
            const heights = await page
              .locator('[data-mcp-screens] button, [data-mcp-screens] > label')
              .evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height));
            expect(heights.length).toBeGreaterThan(0);
            for (const height of heights) expect(height).toBeGreaterThanOrEqual(44);
          }
          if (view === 'review') {
            const tabs = page.locator('fieldset button');
            expect(await tabs.nth(0).getAttribute('aria-pressed')).toBe('true');
            expect(await tabs.nth(0).evaluate(node => getComputedStyle(node).backgroundColor)).not.toBe(
              await tabs.nth(1).evaluate(node => getComputedStyle(node).backgroundColor),
            );
            const gaps = await page.evaluate(() => {
              const rect = (selector: string) => {
                const element = document.querySelector(selector);
                if (element === null) throw new Error(`Missing review element: ${selector}`);
                return element.getBoundingClientRect();
              };
              const section = '[data-mcp-screens]';
              const help = rect(`${section} > p`);
              const review = rect(`${section} > div > button`);
              const card = rect('[data-mcp-screens-review]');
              const tabs = rect('fieldset');
              const article = rect('article');
              const heading = rect('article > header');
              const preview = rect('[data-mcp-screen-preview]');
              const sha = rect('article > p');
              const details = rect('details');
              return [
                review.top - help.bottom,
                card.top - review.bottom,
                article.top - tabs.bottom,
                preview.top - heading.bottom,
                sha.top - preview.bottom,
                details.top - sha.bottom,
              ];
            });
            for (const gap of gaps) {
              expect(gap).toBeGreaterThanOrEqual(8);
              expect(gap).toBeLessThanOrEqual(12);
            }
            const footer = await page.locator('footer').evaluate(node => ({
              border: parseFloat(getComputedStyle(node).borderTopWidth),
              background: getComputedStyle(node).backgroundColor,
            }));
            expect(footer.border).toBeGreaterThan(0);
            expect(footer.background).not.toBe('rgba(0, 0, 0, 0)');
          }
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
          if (pictures !== '')
            await page.screenshot({ path: join(pictures, `screens-${view}-${width}-${theme}.png`), fullPage: true });
          if (view === 'review') {
            expect(await page.getByRole('button', { name: 'Allow these 2 screens and turn on' }).isDisabled()).toBe(
              true,
            );
            await page.getByText('1 of 2 looked at', { exact: true }).waitFor();
            expect(await page.locator('[data-mcp-screen-progress]').textContent()).toBe('1 of 2 looked at');
            await page.getByRole('button', { name: 'Data table', exact: true }).click();
            await page.getByText('2 of 2 looked at', { exact: true }).waitFor();
            expect(await page.locator('[data-mcp-screen-progress]').textContent()).toBe('2 of 2 looked at');
            await page.getByRole('button', { name: 'Allow these 2 screens and turn on' }).click();
            await page.waitForFunction(
              () => document.querySelector<HTMLInputElement>('[data-mcp-server-screens-switch]')?.checked === true,
            );
            expect(await page.locator('iframe').count()).toBe(0);
            expect(
              await page.evaluate(() =>
                (window as unknown as { __screenReview: { calls: { route: string }[] } }).__screenReview.calls.some(
                  call => call.route.endsWith('/switch'),
                ),
              ),
            ).toBe(false);
            if (pictures !== '')
              await page.screenshot({ path: join(pictures, `screens-allowed-${width}-${theme}.png`), fullPage: true });
          }
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      });

test('the shipped sealed preview blocks computed HTTPS, data and blob imports and importScripts', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 900 } });
  const page = await context.newPage();
  const requests: string[] = [];
  page.on('response', response => {
    if (response.url().startsWith('https://imports.example.invalid/')) requests.push(response.url());
  });
  try {
    await page.goto(`${server?.url.origin}/?view=imports&theme=studio-light`);
    await page.getByRole('button', { name: 'Review screens', exact: true }).click();
    const body = page.frameLocator('iframe').locator('body[data-import-probes="blocked,blocked,blocked,blocked"]');
    await body.waitFor();
    await page.frameLocator('iframe').locator('body[data-blocked-imports="blob,data,https"]').waitFor();
    expect(await body.getAttribute('data-import-ran')).toBeNull();
    expect(requests).toEqual([]);
    expect(await page.locator('iframe').getAttribute('sandbox')).toBe('allow-scripts');
  } finally {
    await context.close();
  }
});
