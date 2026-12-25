import { describe, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/one-press-scene.tsx', from: import.meta.dir, shots: 'ONEPRESS' });

describe('one-press page', () => {
  for (const width of [390, 1280]) {
    it(`looks right at ${width}`, () =>
      scene.open({ width, scheme: 'light' }, async (page, run) => {
        await run.goto('/?theme=studio-light');
        await page.getByText('May move by itself').first().waitFor();
        await settled(page);
        await run.shot(page, `a-idle-${width}`, { fullPage: true });
        await page.getByRole('button', { name: 'Fill in the recommended values' }).click();
        await page.getByLabel('Work login may move ferrets by itself').click();
        await settled(page);
        await run.shot(page, `b-filled-${width}`, { fullPage: true });
        await page.getByRole('button', { name: 'Put back' }).scrollIntoViewIfNeeded();
        await page.evaluate(() => window.scrollBy(0, 200));
        await settled(page);
        await run.shot(page, `c-recommended-${width}`);
        const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        console.log(`SIDEWAYS ${width}: ${sideways}`);
      }));
  }
});
