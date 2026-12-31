import { describe, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);
const scene = visualScene({ entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname, shots: 'MENU_LIST' });
const CELLS = [
  [390, 'right-board', '&layout=right-board'],
  [390, 'fresh', ''],
  [390, 'never', '&layout=never'],
  [757, 'right-board', '&layout=right-board'],
  [1280, 'fresh', ''],
  [1280, 'phone-right', '&layout=phone-right'],
] as const;
describe('pictures of the phone menu', () => {
  it('takes them', async () => {
    for (const [width, name, query] of CELLS)
      await scene.open({ width, mode: 'light' }, async (page, run) => {
        await run.goto(`/d/ws/ferrets?theme=studio-light${query}`);
        await page.waitForSelector('#root *');
        await settled(page, { within: 30_000 });
        if (width < 768) await page.locator('button[aria-label="Menu"]').first().click();
        await page.waitForSelector('.fy-drawer');
        await settled(page, { within: 30_000 });
        for (const mode of ['light', 'dark']) {
          await page.evaluate(async m => {
            document.documentElement.dataset.mode = m;
            await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
          }, mode);
          await run.shot(page, `${width}-${name}-${mode}`);
        }
      });
  });
});
