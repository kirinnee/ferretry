/** The PRs & CI list on a phone, opened on the red count's link: only the failing PRs show, and All brings the rest. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/pulls-list-scene.tsx', from: import.meta.dir });

describe('PRs & CI screen (phone)', () => {
  it('opens on the Failing filter, shows exactly the red PRs, and All shows the rest', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      await run.goto('/?theme=studio-light&case=failing&filter=failing');
      await page.waitForSelector('[data-pull-row]');
      await settled(page);
      // Two old red PRs behind 25 newer healthy ones: exactly the red ones are drawn, the chip says so, and All brings the rest.
      expect(await page.locator('[data-pull-row]').count()).toBe(2);
      expect(await page.locator('[data-pull-ci="failing"]').count()).toBe(2);
      expect(await page.locator('[data-pulls-filter="failing"]').getAttribute('aria-pressed')).toBe('true');
      await page.locator('[data-pulls-filter="all"]').click();
      expect(await page.locator('[data-pull-row]').count()).toBe(20);
      await page.locator('[data-pulls-filter="failing"]').click();
      expect(await page.locator('[data-pull-row]').count()).toBe(2);
      const sideways = await page.evaluate(() => {
        const main = document.querySelector('[data-pulls-list]');
        return Math.max(
          document.documentElement.scrollWidth - document.documentElement.clientWidth,
          main === null ? 0 : main.scrollWidth - main.clientWidth,
        );
      });
      expect(sideways).toBeLessThanOrEqual(0);
      expect(run.errors).toEqual([]);
    }));
});
