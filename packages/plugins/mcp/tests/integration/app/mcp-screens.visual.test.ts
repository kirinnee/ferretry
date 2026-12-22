/** Approving an MCP server's screens on a phone: the review shows each screen in a sandboxed frame, and Allow waits until every screen was looked at. */
import { describe, expect, it } from 'bun:test';
import { visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: './fixtures/mcp-screens-scene.tsx', from: import.meta.dir });
type Window = typeof globalThis & { __screenReview: { calls: { route: string }[] } };
const allow = 'Allow these 2 screens and turn on';

describe('MCP screens review (phone)', () => {
  it('shows the screen in a sandboxed frame, keeps Allow off until both are looked at, then turns the server on', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      // The sandboxed frame loads its own document from a URL that is not the scene's origin: lift the helper's outside-request block for this page.
      await page.context().unroute('**/*');
      await run.goto('/?theme=studio-light&view=review');
      await page.getByRole('button', { name: 'Review screens', exact: true }).click();
      await page.locator('[data-mcp-screens-review]').waitFor();
      expect(await page.locator('[data-mcp-screen-preview]').count()).toBe(1);
      expect(await page.locator('iframe').getAttribute('sandbox')).toBe('allow-scripts');
      await page.frameLocator('iframe').locator('body[data-initialized="yes"]').waitFor();
      await page.getByText('Show full text', { exact: true }).click();
      expect(await page.locator('pre').textContent()).toContain('No data connected');
      const asked = (route: string) =>
        page.evaluate(
          r => (window as unknown as Window).__screenReview.calls.some(call => call.route.includes(r)),
          route,
        );
      expect(await asked('/apps/'), 'looking at a screen never fetches the app').toBe(false);
      expect(await page.getByRole('button', { name: allow }).isDisabled()).toBe(true);
      expect(await page.locator('[data-mcp-screen-progress]').textContent()).toBe('1 of 2 looked at');
      await page.getByRole('button', { name: 'Data table', exact: true }).click();
      await page.getByText('2 of 2 looked at', { exact: true }).waitFor();
      await page.getByRole('button', { name: allow }).click();
      await page.waitForFunction(
        () => document.querySelector<HTMLInputElement>('[data-mcp-server-screens-switch]')?.checked === true,
      );
      expect(await page.locator('iframe').count()).toBe(0);
      expect(await asked('/switch'), 'the approval is not a switch call').toBe(false);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(run.errors).toEqual([]);
    }));
});
