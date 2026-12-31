import { describe, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);
const scene = visualScene({ entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname, shots: 'MENU_LIST' });
const CELLS = [
  // 1. the Inbox sheet's Menu, closed and then open over the sheet
  [390, 'inbox', '/d/ws/agenda?theme=studio-light'],
  [757, 'inbox', '/d/ws/agenda?theme=studio-light'],
  // 2. the wide drawer (768 and up) with another screen in the right column
  [900, 'wide-right-board', '/d/ws/ferrets?theme=studio-light&layout=right-board'],
  [1280, 'wide-right-board', '/d/ws/ferrets?theme=studio-light&layout=right-board'],
  // 3. layout Never: the list is drawn on a phone and wide
  [390, 'never', '/d/ws/ferrets?theme=studio-light&layout=never'],
  [1280, 'never', '/d/ws/ferrets?theme=studio-light&layout=never'],
] as const;
describe('pictures', () => {
  it('takes them', async () => {
    for (const [width, name, path] of CELLS)
      await scene.open({ width, mode: 'light' }, async (page, run) => {
        await run.goto(path);
        await page.waitForSelector('#root *');
        await settled(page, { within: 30_000 });
        if (width < 768) await page.locator('button[aria-label="Menu"], [data-chat-menu]').first().click();
        await page.waitForSelector('.fy-drawer [data-sbar-session]');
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
