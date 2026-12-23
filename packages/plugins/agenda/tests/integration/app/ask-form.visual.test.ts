/** The form of an agenda round in real Chrome at 390, 720x900 and 1280: every control a finger can hit, nothing wider than the screen. */
import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/ask-form-scene.tsx', from: import.meta.dir, shots: 'ASK_FORM' });
const CELLS = [
  { width: 390, height: 844 },
  { width: 720, height: 900 },
  { width: 1280, height: 800 },
] as const;

/** The whole sheet as a picture: the page's own box scrolls, so a full-page shot would cut it. */
const snap = async (page: Page, name: string): Promise<void> => {
  const dir = process.env.FY_ASK_FORM_SHOTS_DIR ?? '';
  if (dir === '') return;
  // The page fills the viewport; a tall one shows the whole sheet down to Send.
  await page.setViewportSize({ width: page.viewportSize()?.width ?? 1280, height: 2200 });
  await page.locator('[data-ask-page]').screenshot({ path: join(dir, `${name}.png`) });
};

describe('the form of an agenda round (real Chrome)', () => {
  for (const cell of CELLS) {
    it(`draws every field kind, answers them and fits at ${cell.width}`, () =>
      scene.open({ ...cell, scheme: 'light' }, async (page, run) => {
        await run.goto('/?theme=studio-light&words=1');
        await page.waitForSelector('[data-agenda-form]');
        await settled(page);
        await snap(page, `${cell.width}-empty`);

        // Nothing is picked for him, and Send is off.
        expect(await page.locator('[aria-pressed="true"], input:checked').count()).toBe(0);
        expect(await page.locator('[data-form-send]').isDisabled()).toBe(true);

        await page.locator('[data-form-field="region"] label', { hasText: 'Europe' }).click();
        await page.locator('[data-form-field="alerts"] label', { hasText: 'A page' }).click();
        await page.locator('[data-form-field="alerts"] label', { hasText: 'A chat note' }).click();
        await page.locator('[data-form-field="restart"] button', { hasText: 'No' }).click();
        await page.locator('[data-form-field="note"] textarea').fill('Nights are fine. '.repeat(6));
        await settled(page);
        await snap(page, `${cell.width}-picked`);
        expect(await page.locator('[data-form-count]').textContent()).toContain('4 of 5 answered');

        // Every control is at least 44 px high, and nothing is wider than the screen.
        const low = await page.evaluate(() =>
          [
            ...document.querySelectorAll<HTMLElement>(
              '[data-agenda-form] button, [data-agenda-form] label, [data-agenda-form] textarea',
            ),
          ]
            .filter(each => each.offsetParent !== null && each.getBoundingClientRect().height < 43.5)
            .map(each => `${each.tagName} ${each.textContent?.slice(0, 20)} ${each.getBoundingClientRect().height}`),
        );
        expect(low).toEqual([]);
        const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(wide).toBeLessThanOrEqual(0);
        expect(run.errors).toEqual([]);
      }));
  }
});
