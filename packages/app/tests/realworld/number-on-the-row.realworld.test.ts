/**
 * THE NUMBER ON A FERRET'S ROW, in a real browser over the real app and the fake machine (`fixtures/mobile-scene.tsx?asks=<n>`, ferret "zoe"): a REAL press on
 * the number at the ferret's row opens that ferret's first open item over its chat at once, and a press 6 px beside the number is the row's own press:
 * the chat. At 1280 (the side list) and 390 (the page list). Set FY_NUMBERROW_SHOTS_DIR to keep pictures. Made-up words only.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);
const scene = visualScene({
  entry: new URL('../integration/fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'NUMBERROW',
});

describe('the number on the ferret row', () => {
  for (const cell of [
    { width: 1280, from: '/d/ws/ferrets/zoe/chat?asks=3' },
    { width: 390, from: '/d/ws/ferrets?asks=3' },
  ])
    for (const beside of [false, true])
      it(`${cell.width} px: a real press ${beside ? '6 px beside the number is the chat' : 'on the number opens the first item'}`, () =>
        scene.open({ width: cell.width, height: 844, scheme: 'dark' }, async (page, run) => {
          await run.goto(cell.from);
          const link = page.locator('[data-sbar-row="zoe"] [data-sbar-number-link]').first();
          await link.waitFor({ timeout: 60_000 });
          await settled(page, { within: 30_000 });
          const box = await link.boundingBox();
          expect(box, 'the number link has a box').not.toBeNull();
          if (box === null) return;
          expect(box.width, 'a target of at least 24 px').toBeGreaterThanOrEqual(23.5);
          expect(box.height).toBeGreaterThanOrEqual(23.5);
          await run.shot(page, `${cell.width}-${beside ? 'beside' : 'on'}-0-before`);
          if (beside) await page.mouse.click(box.x + box.width + 6, box.y + box.height / 2);
          else await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
          await settled(page, { within: 30_000 });
          await run.shot(page, `${cell.width}-${beside ? 'beside' : 'on'}-1-after`);
          const path = new URL(page.url()).pathname;
          if (beside) expect(path, 'the chat').toMatch(/\/ferrets\/zoe\/chat$/u);
          else expect(path, 'the item, over the chat').toMatch(/\/agenda\/zoe\/A\d+$/u);
          expect(run.errors).toEqual([]);
        }));
});
