/** The Browser panel shows the page the agent opened, selected for its own viewer and nobody else's (phone). */
import { describe, expect, it } from 'bun:test';
import { visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/browser-show-page-scene.tsx', from: import.meta.dir });
describe('the Browser panel shows the page the agent opened (phone)', () => {
  it('shows the page, selects it for its own viewer, and leaves the other viewer alone', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      await run.goto('/?theme=studio-light');
      await page.getByText('Where to?').waitFor();
      await page.evaluate(() => window.__show('p2'));
      await page.locator('[data-shown-page="p2"]').waitFor();
      expect(await page.getByRole('heading', { name: 'Invoice 88' }).count()).toBe(1);
      expect(await page.getByText('Where to?').count()).toBe(0);
      expect(await page.getByLabel('Shared remote browser').count()).toBe(1);
      // Selected for THIS viewer, never before the daemon had named it, so a second viewer of the same ferret is still on its page.
      const acts = await page.evaluate(() => window.__acts.filter(act => act.action === 'activate-page'));
      expect(acts.length).toBeGreaterThan(0);
      expect(acts.every(act => act.pageId === 'p2' && act.viewer === 'v1')).toBe(true);
      expect(await page.evaluate(() => window.__pageOf('v1'))).toBe('p2');
      expect(await page.evaluate(() => window.__pageOf('other'))).toBe('p1');
      expect(run.errors).toEqual([]);
    }));
});
