/** An agenda item that stays open while the device is offline: answered elsewhere, the device comes back, the page tells the truth within 10 s. 390 px. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/item-back-scene.tsx', from: import.meta.dir, shots: 'ITEM_BACK' });
const OTHER = 'fy:agenda:kept';

describe('an open agenda item after the connection is back (390 px)', () => {
  for (const press of [false, true]) {
    it(`shows the truth within 10 seconds ${press ? 'after a press while offline' : 'without a press'}, and leaves another item's half-filled form alone`, () =>
      scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
        await run.goto('/?theme=studio-light');
        // Another item's half-filled form stands on this device.
        await page.evaluate(key => {
          const kept = { format: 1, kept: { 'fy_daemon_scene/A5/form/1': { text: '{"region":"EU"}', at: Date.now() } } };
          localStorage.setItem(key, JSON.stringify(kept));
        }, OTHER);
        await page.waitForSelector('[data-form-send]');
        await settled(page);
        await run.shot(page, `back-1-open-${press}`);
        await page.evaluate(() => {
          const w = window as unknown as Record<string, (arg?: unknown) => void>;
          w.__offline?.(true);
          w.__elsewhere?.();
        });
        if (press) {
          await page.locator('[data-form-field="region"] label, [data-form-field="region"] button').first().click();
          await page.click('[data-form-send]');
          await settled(page);
          await run.shot(page, `back-2-press-${press}`);
          expect(await page.locator('[data-form-send]').count(), 'still open: the press was refused').toBe(1);
        }
        const started = Date.now();
        await page.evaluate(() => (window as unknown as Record<string, () => void>).__back?.());
        await page.waitForFunction(() => document.querySelector('[data-form-send]') === null, undefined, { timeout: 10_000 });
        const took = Date.now() - started;
        await settled(page);
        await run.shot(page, `back-3-after-${press}`);
        expect(took, `the truth took ${took} ms`).toBeLessThan(10_000);
        const kept = await page.evaluate(key => localStorage.getItem(key) ?? '', OTHER);
        expect(kept, 'the other item keeps its half-filled form').toContain('fy_daemon_scene/A5/form/1');
        expect(run.errors).toEqual([]);
      }));
  }
});
