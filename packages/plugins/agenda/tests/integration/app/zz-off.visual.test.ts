import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';
const scene = visualScene({ entry: 'fixtures/zz-off-scene.tsx', from: import.meta.dir, shots: 'TOPICSOFF' });
describe('pictures', () => {
  for (const topics of ['off', 'on'])
    for (const view of ['inbox', 'log', 'item', 'topic'])
      for (const scheme of ['light', 'dark'] as const) {
        if (view === 'topic' && topics === 'on') continue;
        it(`${view} ${topics} ${scheme}`, () =>
          scene.open({ width: 390, scheme }, async (page, run) => {
            await run.goto(`/d/x/agenda?view=${view}&topics=${topics}&theme=studio-${scheme}`);
            if (view === 'item') await page.click('[data-item-tab="garden"]', { timeout: 15_000 });
            else await page.waitForSelector(view === 'topic' ? '[data-topics-off]' : `[data-place-body="${view}"]`, { timeout: 15_000 });
            if (view === 'inbox') await page.waitForSelector('[data-row-answer]', { timeout: 15_000 });
            await settled(page);
            await run.shot(page, `${view}-${topics}-${scheme}`);
            console.log(`##TEXT ${view} ${topics}: ${(await page.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ').slice(0, 700)}`);
            console.log('##ERR', JSON.stringify(run.errors));
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
          }));
      }
});
