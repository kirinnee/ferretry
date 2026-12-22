/** A public MCP install on a phone: the review shows the exact command before Confirm, installing leaves it switched off, and its link opens the stored row. */
import { describe, expect, it } from 'bun:test';
import { visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/public-install-scene.tsx', from: import.meta.dir });

describe('public install (phone)', () => {
  it('reviews the command first, installs switched off, and opens the exact stored row without turning it on', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      await run.goto('/?case=mcp&mode=light');
      await page.waitForSelector('[data-registry-confirm]');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(await page.locator('[data-registry-confirm]').innerText()).toContain(
        'npx -y @example/weather@2.3.4 --mode=read-only',
      );
      expect(await page.locator('[data-review-line^="REGION suggestion"] .font-mono').innerText()).toBe('west');
      await page.locator('[data-registry-install]').click();
      await page.waitForSelector('[data-public-installed]');
      expect(await page.locator('[data-public-installed]').innerText()).toContain('Installed, switched off.');
      await page.locator('[data-public-stored-link]').click();
      await page.waitForURL(`${run.origin}/d/alpha/settings/mcp?stored=weather`);
      const row = page.locator('[data-mcp-stored-row="weather"][data-linked]');
      await row.waitFor({ state: 'visible' });
      expect(await row.innerText()).toContain('From registry.modelcontextprotocol.io, not signed by a person');
      expect(await row.getByRole('button', { name: 'Turn on…', exact: true }).count()).toBe(1);
      expect(await page.locator('[data-mcp-stored-row="another-server"][data-linked]').count()).toBe(0);
      expect(await page.evaluate(() => sessionStorage.getItem('public-auto-activation'))).toBeNull();
      expect(run.errors).toEqual([]);
    }));
});
