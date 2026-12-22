/**
 * The Time view on a phone, in a real browser: it fits and a tap on a bar zooms to it. The same page then times the bare chart over
 * 1,800 bars (1,500 on the main lane, 300 beside it) and prints what it measured, so the claim "stays smooth" has a number on the machine
 * that ran it: it asserts only that every bar was drawn, because a speed budget measured beside other test processes measures them.
 */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/time-scene.tsx', from: import.meta.dir });

describe('Time view (phone)', () => {
  it('fits 390 px, zooms to a tapped bar, and draws 1,800 bars while reporting how long a window change takes', () =>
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
      await run.goto('/?measure=1&theme=studio-light');
      await page.waitForSelector('#measure', { timeout: 120_000 });
      const measured = JSON.parse((await page.locator('#measure').textContent()) ?? '{}') as { bars: number };
      console.error(`timeline chart measure: ${JSON.stringify(measured)}`);
      expect(measured.bars).toBe(1_800);
      expect(run.errors).toEqual([]);
    }));
});
