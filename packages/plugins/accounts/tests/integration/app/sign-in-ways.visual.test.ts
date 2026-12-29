/** The steps Ferretry keeps for sites, on the Accounts screen at 390 and 1280: empty, one, three with a long address, and a Forget. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/sign-in-ways-scene.tsx', from: import.meta.dir, shots: 'SIGN_IN_WAYS' });

describe('the steps Ferretry keeps for sites', () => {
  for (const width of [390, 1280] as const) {
    it(`draws nothing when there are none, and the rows when there are, at ${width}`, () =>
      scene.open({ width, scheme: 'light' }, async (page, run) => {
        await run.goto('/?theme=studio-light&ways=none');
        await page.waitForSelector('[data-accounts-screen]');
        await settled(page);
        expect(await page.locator('[data-accounts-sign-in-ways]').count()).toBe(0);
        await run.shot(page, `ways-none-${width}`);

        await run.goto('/?theme=studio-light&ways=many');
        await page.waitForSelector('[data-sign-in-way]');
        await settled(page);
        expect(await page.locator('[data-sign-in-way]').count()).toBe(3);
        expect(await page.locator('[data-sign-in-way-address]').first().textContent()).toBe(
          'https://login.example.com',
        );
        expect(await page.locator('[data-sign-in-way-steps]').first().textContent()).toBe(
          'Username, password, code from an app',
        );
        const boxes = await page.locator('[data-sign-in-way-forget]').evaluateAll(each =>
          each.map(button => {
            const box = button.getBoundingClientRect();
            return [box.width, box.height];
          }),
        );
        for (const [w, h] of boxes ?? []) {
          expect(w).toBeGreaterThanOrEqual(44);
          expect(h).toBeGreaterThanOrEqual(44);
        }
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
        ).toBe(true);
        await page.locator('[data-sign-in-way-forget]').first().scrollIntoViewIfNeeded();
        await run.shot(page, `ways-many-${width}`, { fullPage: true });

        await page.locator('[data-sign-in-way-forget]').first().click();
        await settled(page);
        expect(await page.locator('[data-sign-in-way]').count()).toBe(2);
        await run.shot(page, `ways-forgotten-${width}`, { fullPage: true });
        expect(run.errors).toEqual([]);
      }));
  }
});
