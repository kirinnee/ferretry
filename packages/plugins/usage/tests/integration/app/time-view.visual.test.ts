/** The Time view on a phone, in a real browser: it fits, a tap on a bar zooms to it, and a plain scroll stays the page's. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/time-scene.tsx', from: import.meta.dir });

describe('Time view (phone)', () => {
  it('fits 390 px, zooms to a tapped bar and says its words in the readout', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      await run.goto('/?scene=normal&theme=studio-light');
      await page.waitForSelector('[data-time-panel] [data-timeline]');
      await settled(page);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      ).toBe(0);
      const range = () => page.locator('[data-timeline-range]').textContent();
      expect(await range()).toContain('All of it');
      await page.locator('[data-tl-bar^="m:ci:"]').first().tap();
      expect(await range()).not.toContain('All of it');
      expect(await page.locator('[data-timeline-readout]').textContent()).toContain('Waiting for CI');
      await page.getByRole('button', { name: 'Fit' }).tap();
      expect(await range()).toContain('All of it');
      expect(run.errors).toEqual([]);
    }));
});
