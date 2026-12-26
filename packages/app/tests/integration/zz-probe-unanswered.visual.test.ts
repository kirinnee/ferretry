import { describe, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);
const sceneHost = visualScene({ entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname, shots: 'PROBE' });
describe('probe', () => {
  it('lists what the fake machine has no answer for', () =>
    sceneHost.open({ width: 390, scheme: 'dark' }, async (page, run) => {
      await run.goto('/d/ws?theme=watercolour-dark&style=paint');
      await page.waitForSelector('.fy-need', { timeout: 60_000 });
      await page.waitForTimeout(6000);
      await settled(page, { within: 30_000 }).catch(() => undefined);
      const read = await page.evaluate(() => ({
        unanswered: (window as unknown as { __fakeRequests: string[] }).__fakeRequests,
        lines: [...document.querySelectorAll('.fy-need')].map(row => (row.textContent ?? '').trim().slice(0, 80)),
      }));
      process.stdout.write(`PROBE ${JSON.stringify(read)}\n`);
    }));
});
