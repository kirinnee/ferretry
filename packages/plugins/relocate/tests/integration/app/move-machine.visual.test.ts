/** Moving a ferret to another machine on a phone, one walk: pick the machine, review what would move, confirm. */
import { describe, expect, it } from 'bun:test';
import { visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/move-scene.tsx', from: import.meta.dir });

describe('Move to another machine (phone)', () => {
  it('picks a machine, reviews what moves and what stays, and confirms', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      await run.goto('/?theme=studio-light&style=studio');
      await page.waitForSelector('[data-move-step="pick"]');
      const pick = (await page.textContent('[data-move-step="pick"]')) ?? '';
      expect(pick).toContain('Laptop');
      expect(pick).toContain('offline');
      expect(await page.locator('[data-move-release]').count()).toBe(0);
      await page.click('text=Check what would move');
      await page.waitForSelector('[data-move-step="review"]');
      const table = (await page.textContent('[data-move-step="review"]')) ?? '';
      expect(table).toContain('Moves with it');
      expect(table).toContain('Stays on this machine');
      expect(table).toContain('Left behind by name: .env, node_modules, deploy.pem');
      await page.click('text=Move to Laptop');
      await page.waitForSelector('[data-move-step="done"]');
      expect(await page.textContent('[data-move-step="done"]')).toContain('Open on Laptop');
      expect(await page.getAttribute('[data-move-step="done"] a', 'href')).toContain('/chat/g9');
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      ).toBeLessThanOrEqual(0);
      expect(run.errors).toEqual([]);
    }));
});
