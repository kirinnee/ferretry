import { describe, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/one-press-scene.tsx', from: import.meta.dir, shots: 'ONEPRESS' });

describe('one-press page', () => {
  for (const width of [390, 1280]) {
    it(`looks right at ${width}`, () =>
      scene.open({ width, scheme: 'light' }, async (page, run) => {
        await run.goto('/?theme=studio-light&jev=set');
        await page.getByText('Recommended values').first().waitFor();
        await settled(page);
        await page.getByText('Recommended values').first().scrollIntoViewIfNeeded();
        await run.shot(page, `d-before-${width}`);
        await page.getByRole('button', { name: 'Fill in the recommended values' }).click();
        await page.getByLabel('Work login may move ferrets by itself').click();
        await settled(page);
        await page.locator('[data-warden-recommended-filled]').evaluate(el => el.scrollIntoView({ block: 'start' }));
        await page.evaluate(() => window.scrollBy(0, -60));
        await run.shot(page, `e-filled-${width}`);
        await page.getByText('Save changes').first().scrollIntoViewIfNeeded();
        await run.shot(page, `f-list-${width}`);
        await page.getByRole('button', { name: 'Save Warden settings' }).click();
        await settled(page);
        await page.getByText('Recommended values').first().scrollIntoViewIfNeeded();
        await run.shot(page, `g-after-save-${width}`);
        await page.goto(page.url().replace('jev=set', 'jev=not_named'));
        await page.getByText('Recommended values').first().waitFor();
        await page.getByText('Recommended values').first().scrollIntoViewIfNeeded();
        await run.shot(page, `h-not-named-${width}`);
      }));
  }
});
