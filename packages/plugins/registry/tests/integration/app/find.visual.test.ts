/** Find on a phone: a result's Download opens its review (the install button is behind it), with no sideways scroll. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/find-scene.tsx', from: import.meta.dir });

describe('Find (phone)', () => {
  it('shows the results, and pressing Download opens the review with its install button', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      await run.goto('/?style=studio&mode=light&case=review');
      await page.waitForSelector('[data-find-download]', { timeout: 20_000 });
      await page.locator('[data-find-download]').first().click();
      await page.waitForSelector('[data-shared-install-button]', { timeout: 15_000 });
      await settled(page);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      expect(run.errors).toEqual([]);
    }));
});
