/** The password sheet on a phone: history, then make a password, be asked before replacing the current one, and see it saved. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/account-password-scene.tsx', from: import.meta.dir });

describe('the password sheet (phone)', () => {
  it('makes a password, asks before replacing the current one, and says the new one is saved', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      await run.goto('/?theme=studio-light');
      await page.waitForSelector('[data-accounts-history-use]');
      expect(await page.locator('[data-accounts-history-use]').count()).toBe(3);
      expect(await page.locator('[data-accounts-history-passwords]').textContent()).toContain('10 kept, last changed');
      await page.locator('[data-accounts-generator-open]').click();
      await page.locator('[data-accounts-generator-make]').click();
      await page.waitForSelector('[data-accounts-generator-replace]');
      expect(await page.locator('[data-accounts-generator-replace]').textContent()).toBe(
        'Replace the current password? The old one stays in history.',
      );
      await page.locator('[data-accounts-generator-make]').click();
      await page.waitForSelector('[data-accounts-generator-made]');
      expect(await page.locator('[data-accounts-generator-made]').textContent()).toContain(
        'New password made and saved (24 characters).',
      );
      await settled(page);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
      ).toBe(true);
      expect(run.errors).toEqual([]);
    }));
});
