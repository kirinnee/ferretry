/** The Logins tab on a phone: a key pasted into the full Add-login form is masked, then refused, and the slot is cleared. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/logins-settings-scene.tsx', from: import.meta.dir });
/** A FAKE key, never a real one. */
const FAKE_PASTED_KEY = 'sk-or-v1-FAKE0000000000000000000000000000';

describe('the Logins settings tab (phone)', () => {
  it('takes a pasted key in its own hidden field, and the page holds no copy of it before the press or after a refused add', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      await run.goto('/?theme=studio-light&view=list');
      await page.locator('[data-login-card-wrap]').first().waitFor({ state: 'visible' });
      await page.locator('[data-add-login]').first().click();
      // The other tools and API keys sit behind one fold.
      await page.locator('[data-add-login-more] summary').click();
      await page.locator('[data-provider-tile="zai-glm"]').click();
      await page.locator('[data-quick-key-more]').click();
      const slot = page.locator('[data-add-login-form="zai-glm"] input').first();
      const key = page.locator('[data-add-login-key] input').first();
      await key.fill(FAKE_PASTED_KEY);
      expect(await key.getAttribute('type'), 'the key is typed into a password field').toBe('password');
      const html = (): Promise<string> => page.evaluate(() => document.documentElement.outerHTML);
      expect(await html(), 'BEFORE the press the page’s own HTML holds no copy of the key').not.toContain(
        FAKE_PASTED_KEY,
      );
      await page.locator('[data-change-submit]').click();
      await page.locator('[data-change-refusal]').waitFor({ state: 'visible' });
      // The key is in its own field only (or already in the Vault); the slot holds the reference, and no copy is in the page.
      expect(await slot.evaluate(node => (node as HTMLInputElement).type), 'the slot is a plain reference field').toBe(
        'text',
      );
      expect(await html(), 'after a refused add the page’s own HTML holds no copy of the key').not.toContain(
        FAKE_PASTED_KEY,
      );
      expect(await page.evaluate(() => document.body.innerText), 'the key is never drawn as text').not.toContain(
        FAKE_PASTED_KEY,
      );
      await settled(page);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(
        0,
      );
      expect(run.errors).toEqual([]);
    }));
});
