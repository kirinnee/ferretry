/** Approving an MCP server's screens on a phone: the review shows each screen in a sandboxed frame, and Allow waits until every screen was looked at. */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: './fixtures/mcp-screens-scene.tsx', from: import.meta.dir });
const allow = 'Allow these 2 screens and turn on';
let directory = '';
let frame = '';
/** The app's own answer for the sandboxed frame, as the daemon serves it. */
const serveFrame = (page: import('playwright-core').Page) =>
  page.route('**/mcp-app.html', route =>
    route.fulfill({
      body: frame,
      contentType: 'text/html',
      headers: { 'content-security-policy': "frame-ancestors 'self'; sandbox allow-scripts" },
    }),
  );
/** The sandboxed frame's own document, built by the app's fixture builder and served at /mcp-app.html. */
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'fy-screen-review-'));
  const builder = new URL('../../../../../app/scripts/build-fy-render-integration-fixture.ts', import.meta.url)
    .pathname;
  const child = Bun.spawn(
    [process.execPath, builder, '--out', directory, '--scene', join(import.meta.dir, 'fixtures/mcp-screens-scene.tsx')],
    {
      cwd: import.meta.dir,
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  const [out, , code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error('the screen frame did not build');
  frame = await readFile((JSON.parse(out.trim().split('\n').at(-1) as string) as { mcpApp: string }).mcpApp, 'utf8');
}, 240_000);
afterAll(async () => rm(directory, { force: true, recursive: true }));

describe('MCP screens review (phone)', () => {
  it('shows the screen in a sandboxed frame, keeps Allow off until both are looked at, then turns the server on', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      await serveFrame(page);
      await run.goto('/?theme=studio-light&view=review');
      await page.getByRole('button', { name: 'Review screens', exact: true }).click();
      await page.locator('[data-mcp-screens-review]').waitFor();
      expect(await page.locator('iframe').getAttribute('sandbox')).toBe('allow-scripts');
      await page.frameLocator('iframe').locator('body[data-initialized="yes"]').waitFor();
      await page.getByText('Show full text', { exact: true }).click();
      expect(await page.locator('pre').textContent()).toContain('No data connected');
      const asked = (route: string) =>
        page.evaluate(
          r =>
            (window as unknown as { __screenReview: { calls: { route: string }[] } }).__screenReview.calls.some(call =>
              call.route.includes(r),
            ),
          route,
        );
      expect(await asked('/apps/'), 'looking at a screen never fetches the app').toBe(false);
      expect(await page.getByRole('button', { name: allow }).isDisabled()).toBe(true);
      await page.getByRole('button', { name: 'Data table', exact: true }).click();
      await page.getByText('2 of 2 looked at', { exact: true }).waitFor();
      await page.getByRole('button', { name: allow }).click();
      await page.waitForFunction(
        () => document.querySelector<HTMLInputElement>('[data-mcp-server-screens-switch]')?.checked === true,
      );
      expect(await page.locator('iframe').count()).toBe(0);
      expect(await asked('/switch'), 'the approval is not a switch call').toBe(false);
      expect(run.errors).toEqual([]);
    }));

  it('the shipped preview blocks computed HTTPS, data and blob imports and importScripts', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      await serveFrame(page);
      await run.goto('/?theme=studio-light&view=imports');
      await page.getByRole('button', { name: 'Review screens', exact: true }).click();
      const inside = page.frameLocator('iframe');
      const body = inside.locator('body[data-import-probes="blocked,blocked,blocked,blocked"]');
      await body.waitFor();
      // Named by the browser's own policy reports, so a network failure cannot pass for a block.
      await inside.locator('body[data-blocked-imports="blob,data,https"]').waitFor();
      expect(await body.getAttribute('data-import-ran')).toBeNull();
      expect(await page.locator('iframe').getAttribute('sandbox')).toBe('allow-scripts');
    }));
});
