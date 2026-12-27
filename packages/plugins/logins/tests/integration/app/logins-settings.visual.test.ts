/** The Logins tab on a phone: a key pasted into the full Add-login form is masked, then refused, and the slot is cleared. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/logins-settings-scene.tsx', from: import.meta.dir });
/** A FAKE key, never a real one. */
const FAKE_PASTED_KEY = 'sk-or-v1-FAKE0000000000000000000000000000';

describe('the Logins settings tab (phone)', () => {
  it('masks a pasted key in the full form and keeps it hidden for a retry after a refused add', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      await run.goto('/?theme=studio-light&view=list');
      await page.locator('[data-login-card-wrap]').first().waitFor({ state: 'visible' });
      await page.locator('[data-add-login]').first().click();
      // The other tools and API keys sit behind one fold.
      await page.locator('[data-add-login-more] summary').click();
      await page.locator('[data-provider-tile="zai-glm"]').click();
      await page.locator('[data-quick-key-more]').click();
      const slot = page.locator('[data-add-login-form="zai-glm"] input').first();
      await slot.fill(FAKE_PASTED_KEY);
      await page.locator('[data-secret-masked]').waitFor({ state: 'visible' });
      expect(await slot.getAttribute('type'), 'the key is typed into a password field').toBe('password');
      await page.locator('[data-change-submit]').click();
      await page.locator('[data-change-refusal]').waitFor({ state: 'visible' });
      // The full form takes a pasted key (it is filed in the Vault under the shown name): a refused add keeps it in its hidden slot, so a retry needs no typing again.
      expect(await slot.inputValue(), 'a refused add keeps the key in its hidden slot').toBe(FAKE_PASTED_KEY);
      expect(await slot.getAttribute('type'), 'and the slot stays a password field').toBe('password');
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
