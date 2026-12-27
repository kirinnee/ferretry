/**
 * THE AGENDA NUMBER, ONE PRESS, in a real browser over the real app and the fake machine (`fixtures/mobile-scene.tsx?asks=<n>`, ferret "zoe"):
 * with ONE open item a press on the number under the box opens THAT item at once (the address is the item's), no list between; with THREE it
 * opens the list as before. At 390 and 1280. Set FY_NUMBERONE_SHOTS_DIR to keep pictures. Made-up words only.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);
const scene = visualScene({
  entry: new URL('../integration/fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'NUMBERONE',
});

describe('the agenda number with one open item', () => {
  for (const width of [390, 1280])
    for (const asks of [1, 3])
      it(`${width} px, ${asks} open: ${asks === 1 ? 'one press opens the item' : 'the list opens'}`, () =>
        scene.open({ width, height: 844, scheme: 'dark' }, async (page, run) => {
          await run.goto(`/d/ws/ferrets/zoe/chat?asks=${asks}`);
          await page.waitForSelector('[data-composer-send]', { timeout: 60_000 });
          await page.waitForSelector('[data-agenda-line]', { timeout: 60_000 });
          await settled(page, { within: 30_000 });
          const label = await page.locator('[data-agenda-line]').getAttribute('aria-label');
          await run.shot(page, `${width}-${asks}-0-before`);
          await page.locator('[data-agenda-line]').click();
          await settled(page, { within: 30_000 });
          await run.shot(page, `${width}-${asks}-1-after`);
          const path = new URL(page.url()).pathname;
          const drawer = await page.locator('[data-agenda-drawer]').count();
          if (asks === 1) {
            expect(label, 'the name says what a press does').toContain('open it');
            expect(path, 'the item itself, at once').toMatch(/\/agenda\/zoe\/A1$/u);
            expect(drawer, 'no list in between').toBe(0);
          } else {
            expect(label).not.toContain('open it');
            expect(path, 'still on the ferret').toMatch(/\/ferrets\/zoe\/chat$/u);
            expect(drawer, 'the list').toBe(1);
          }
          expect(run.errors).toEqual([]);
        }));
});
