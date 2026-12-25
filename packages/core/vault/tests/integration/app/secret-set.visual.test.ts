/**
 * The card of many secrets in a real browser: five secret rows (one replaces, one stays empty), a form-style card with
 * ordinary rows beside two secret ones, and a half-done card. At 390 and 1280 px, light and dark. Made-up names only.
 * Screenshots: `FY_SECRET_SET_SHOTS_DIR`.
 */
import { describe, expect, it } from 'bun:test';
import { cells, settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/secret-set-scene.tsx', from: import.meta.dir, shots: 'SECRET_SET' });
const MATRIX = [
  { width: 390, scheme: 'light' },
  { width: 1280, scheme: 'dark' },
  { width: 390, scheme: 'dark' },
  { width: 1280, scheme: 'light' },
] as const;
const VALUE = 'made-up-typed-0001';

describe('the card of many secrets', () => {
  for (const cell of cells(MATRIX)) {
    it(`draws five rows, replaces one, leaves one empty and sends only the filled ones (${cell.width}, ${cell.scheme})`, () =>
      scene.open(cell, async (page, run) => {
        await run.goto(`/?theme=studio-${cell.scheme}`);
        await page.waitForSelector('[data-scene-ready] [data-input-secret-set]', { timeout: 15_000 });
        await settled(page);
        expect(await page.locator('[data-input-row-kind="secret"]').count()).toBe(5);
        expect(await page.locator('input[type="password"]').count()).toBe(5);
        expect((await page.locator('[data-input-set-promise]').textContent())?.trim()).toBe(
          'Goes straight to the Vault. The ferret is not shown it, but can use it in commands.',
        );
        expect(await page.locator('[data-input-row="b"] [data-input-row-replaces]').count()).toBe(1);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
        ).toBeLessThanOrEqual(0);
        await run.shot(page, `${cell.width}-${cell.scheme}-fresh`, { fullPage: true });

        await page.locator('[data-input-field="a"]').fill(VALUE);
        await page.locator('[data-input-field="b"]').fill(VALUE);
        await page.locator('[data-input-row-tick="b"]').click();
        await settled(page);
        expect(await page.evaluate(() => document.body.innerHTML.includes('made-up-typed'))).toBe(false);
        await run.shot(page, `${cell.width}-${cell.scheme}-typed`, { fullPage: true });
        await page.locator('[data-input-send]').click();
        await page.waitForFunction(() => (window as unknown as { __calls: unknown[] }).__calls.length > 0);
        const sent = await page.evaluate(
          () =>
            (
              window as unknown as {
                __calls: { route: string; init?: { body?: { fields?: { field: string }[]; replace?: string[] } } }[];
              }
            ).__calls[0],
        );
        expect(sent?.init?.body?.fields?.map(field => field.field).sort()).toEqual(['a', 'b']);
        expect(sent?.init?.body?.replace).toEqual(['b']);
        expect(run.errors).toEqual([]);
      }));

    it(`draws a form with two secret rows beside two ordinary ones (${cell.width}, ${cell.scheme})`, () =>
      scene.open(cell, async (page, run) => {
        await run.goto(`/?theme=studio-${cell.scheme}&form=1`);
        await page.waitForSelector('[data-scene-ready] [data-input-secret-set]', { timeout: 15_000 });
        await settled(page);
        expect(await page.locator('[data-input-row-kind="secret"]').count()).toBe(2);
        expect(await page.locator('[data-input-row-kind="ordinary"]').count()).toBe(2);
        expect(await page.locator('[data-input-row-reads]').count()).toBe(2);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
        ).toBeLessThanOrEqual(0);
        await run.shot(page, `${cell.width}-${cell.scheme}-form`, { fullPage: true });
        expect(run.errors).toEqual([]);
      }));

    it(`locks a saved row and says why another was not saved (${cell.width}, ${cell.scheme})`, () =>
      scene.open(cell, async (page, run) => {
        await run.goto(`/?theme=studio-${cell.scheme}&half=1`);
        await page.waitForSelector('[data-scene-ready] [data-input-secret-set]', { timeout: 15_000 });
        await settled(page);
        expect(await page.locator('[data-input-row="a"] input[type="password"]').count()).toBe(0);
        expect(await page.locator('[data-input-row="b"] input[type="password"]').count()).toBe(1);
        await run.shot(page, `${cell.width}-${cell.scheme}-half`, { fullPage: true });
        expect(run.errors).toEqual([]);
      }));
  }
});
