/** SCRATCH (not committed): the h-merging-* pictures. FY_MERGING_SHOTS_DIR=<dir> */
import { describe, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);
const scene = visualScene({ entry: 'fixtures/zz-merging-scene.tsx', from: import.meta.dir, shots: 'MERGING' });

const states = ['waits', 'checking', 'unknown', 'saved'] as const;
describe('merging pictures', () => {
  for (const width of [390, 1280])
    for (const mode of ['light', 'dark'] as const)
      for (const name of [...states, ...(width === 390 ? (['folded'] as const) : [])])
        it(`${name} ${width} ${mode}`, () =>
          scene.open({ width, scheme: mode, height: width === 390 ? 900 : 760 }, async (page, run) => {
            const which = name === 'folded' ? 'waits' : name;
            await run.goto(`/?scene=${which}&theme=studio-${mode}`);
            await page.waitForSelector('[data-settings-section="merging"]');
            await settled(page);
            if (name !== 'folded' && width === 390) {
              await page.locator('[data-settings-toggle="merging"]').click();
            }
            await page.waitForSelector(name === 'folded' ? '[data-settings-summary="merging"]' : '[data-merging]');
            if (name === 'waits') await page.waitForSelector('[data-merging-waiting]');
            if (name === 'unknown') await page.waitForSelector('[data-merging-error]');
            if (name === 'checking') await page.waitForSelector('[data-merging-checking]');
            if (name === 'folded') await page.waitForFunction(() => document.querySelector('[data-settings-summary="merging"]')?.textContent !== 'Who may merge');
            if (name === 'saved') {
              await page.waitForSelector('[data-merging-line]');
              await page.locator('[data-merging] input[type="radio"]').nth(2).check({ force: true });
              await page.locator('[data-save="merging"]').click();
              await page.waitForSelector('[data-saved="merging"]', { timeout: 6000 }).catch(async () => { console.log('PROBE', JSON.stringify(await page.evaluate(() => (window as unknown as { __calls: { route: string; body?: unknown }[] }).__calls.map(c => c.route + ' ' + JSON.stringify(c.body ?? '').slice(0, 160))))); throw new Error('no saved'); });
              await page.waitForFunction(() => /No ferret merges here/u.test(document.querySelector('[data-merging-now]')?.textContent ?? ''));
            }
            await settled(page);
            await page.locator('[data-settings-section="merging"]').scrollIntoViewIfNeeded();
            await run.shot(page, `h-merging-${name}-${width}-${mode}`, { fullPage: true });
          }));
});
