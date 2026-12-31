import { describe, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);
const scene = visualScene({ entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname, shots: 'MENU_LIST' });
describe('probe', () => {
  it('pictures of the inbox', async () => {
    for (const width of [390, 757])
      await scene.open({ width, mode: 'light' }, async (page, run) => {
        await run.goto('/d/ws/agenda?theme=studio-light');
        await page.waitForSelector('.fy-overlay');
        await settled(page, { within: 30_000 });
        await run.shot(page, `inbox-${width}`);
        const info = await page.evaluate(() => ({
          overlay: document.querySelector('.fy-overlay')?.className,
          closers: [...document.querySelectorAll('.fy-overlay button')].map(b => b.getAttribute('aria-label') ?? b.textContent?.slice(0, 14)),
          panel: document.querySelector('.fy-overlay__panel')?.getAttribute('data-ask-page'),
        }));
        console.log('INFO', width, JSON.stringify(info));
      });
  });
});
