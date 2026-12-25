import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/auto-notice-scene.tsx', from: import.meta.dir, shots: 'AUTONOTICE' });

describe('the auto-mode notice card (picture)', () => {
  for (const width of [390, 1280])
    it(`draws Continue and Cancel at ${width}`, () =>
      scene.open({ width, scheme: 'light' }, async (page, run) => {
        await run.goto('/?theme=studio-light');
        await page.waitForSelector('[data-harness-dialog]');
        await settled(page);
        expect(await page.locator('button').count()).toBe(2);
        expect((await page.locator('[data-dialog-option="1"]').textContent())?.trim()).toBe('Continue');
        const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(sideways).toBeLessThanOrEqual(0);
        await run.shot(page, `auto-notice-${width}`, { fullPage: true });
        expect(run.errors).toEqual([]);
      }));
});
