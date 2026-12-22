/** The secret paste card on a phone: it names the secret, its scope and that it replaces a value, then the press answers it. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/paste-scope-scene.tsx', from: import.meta.dir });

describe('paste card into a project (phone)', () => {
  it('names the secret, its scope and the replace, and the press answers the card', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      await run.goto('/?theme=studio-light&style=studio&replace=1');
      await page.waitForSelector('[data-scene-ready] [data-input-paste-to]', { timeout: 15_000 });
      await settled(page);
      expect((await page.locator('[data-input-paste-to]').textContent())?.trim()).toBe(
        'the secret OPENAI_API_KEY in project shop (replacing its value)',
      );
      expect(await page.locator('[data-input-place-name]').inputValue()).toBe('OPENAI_API_KEY');
      expect(await page.locator('[data-input-place-scope] [role="radio"]').count()).toBe(3);
      expect((await page.locator('[data-input-paste-limit]').textContent())?.trim()).toBe(
        'Only sent to platform.openai.com until you change it.',
      );
      expect(await page.locator('[data-input-paste-from]').textContent()).toContain('platform.openai.com');
      expect((await page.locator('[data-input-allow]').textContent())?.trim()).toBe('Replace secret');
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      ).toBeLessThanOrEqual(0);
      await page.locator('[data-input-allow]').click();
      await page.waitForFunction(() => (window as unknown as { __calls: unknown[] }).__calls.length > 0);
      expect(
        await page.evaluate(() => (window as unknown as { __calls: unknown[] }).__calls.length),
        'one answer was sent',
      ).toBe(1);
      expect(run.errors).toEqual([]);
    }));
});
