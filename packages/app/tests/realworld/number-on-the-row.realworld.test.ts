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
      it(`${cell.width} px: a real press ${beside ? '6 px left of the number is the chat' : 'on the number opens the first item'}`, () =>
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
          if (beside) await page.mouse.click(box.x - 6, box.y + box.height / 2);
          else await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
          await settled(page, { within: 30_000 });
          await run.shot(page, `${cell.width}-${beside ? 'beside' : 'on'}-1-after`);
          const path = new URL(page.url()).pathname;
          if (beside) {
            // From the PHONE's list the press lands on a bare chat of a ferret with three questions: its first item opens over it (173b).
            // X shows the chat and it stays the chat. At 1280 the page started at that very chat, so nothing opens a second time.
            if (cell.width <= 640) {
              await page.waitForURL(/\/agenda\/zoe\/A\d+$/u, { timeout: 15_000 });
              await page.keyboard.press('Escape');
              await page.waitForURL(/\/ferrets\/zoe\/chat$/u, { timeout: 15_000 });
              await page.waitForTimeout(3_500);
            }
            expect(new URL(page.url()).pathname, 'the chat').toMatch(/\/ferrets\/zoe\/chat$/u);
          } else expect(path, 'the item, over the chat').toMatch(/\/agenda\/zoe\/A\d+$/u);
          expect(run.errors).toEqual([]);
        }));

  // natalie's drawing: with a mouse the number stands at the row's END, in the same place before and during the hover (within 1 px); the pin and the menu
  // come LEFT of it on hover; nothing lies over the number. A long title is cut at the number's place; a short one has room.
  for (const cell of [
    { name: 'three-digit number', asks: 100, title: 'Tide notes' },
    { name: 'pinned row', asks: 3, title: 'Tide notes', zoe: 'pinned' },
    { name: 'row with sub-ferrets', asks: 3, title: 'Tide notes', zoe: 'helpers' },
    {
      name: 'LONG title',
      asks: 3,
      title: 'Prepare the whole harbour timetable for the autumn season and check every ferry crossing twice',
    },
    { name: 'short title', asks: 3, title: 'Tide notes' },
  ])
    it(`1280 px, mouse over a row with a ${cell.name}: the number stays where it was, the pin and the menu stand left of it, the menu opens from its button, the number opens the item`, () =>
      scene.open({ width: 1280, height: 844, scheme: 'dark' }, async (page, run) => {
        await run.goto(
          `/d/ws/ferrets/zoe/chat?asks=${cell.asks}&title=${encodeURIComponent(cell.title)}${'zoe' in cell ? `&zoe=${cell.zoe}` : ''}`,
        );
        const row = page.locator('[data-sbar-row="zoe"]').first();
        const link = row.locator('[data-sbar-number-link]').first();
        await link.waitFor({ timeout: 60_000 });
        await page.mouse.move(700, 600);
        await settled(page, { within: 30_000 });
        const before = await link.boundingBox();
        await row.hover();
        await settled(page, { within: 5_000 });
        const boxes = async () => ({
          number: await link.boundingBox(),
          pin: await row.locator('[data-sbar-pin]').first().boundingBox(),
          more: await row.locator('[data-sbar-more]').first().boundingBox(),
        });
        const b = await boxes();
        process.stdout.write(`NR ${cell.name} before ${JSON.stringify(before)} during ${JSON.stringify(b)}\n`);
        await run.shot(page, `1280-${cell.name.replace(' ', '-')}-hover`);
        expect(before && b.number && b.pin && b.more, 'the number, the pin and the menu are all drawn').toBeTruthy();
        if (before === null || b.number === null || b.pin === null || b.more === null) return;
        // The hover fades the title's end with a mask; the number must not stand inside anything that carries one (a mask hides its children, an absolute one too).
        const masked = await link.evaluate(() => {
          const badge = document.querySelector('[data-sbar-row="zoe"] [data-sbar-unread]');
          const found: string[] = [];
          for (let at = badge?.parentElement ?? null; at !== null; at = at.parentElement) {
            const m = getComputedStyle(at).maskImage;
            if (m !== '' && m !== 'none') found.push(at.className);
          }
          return found;
        });
        expect(masked, 'nothing that fades stands around the number').toEqual([]);
        expect(Math.abs(before.x - b.number.x), 'the number does not move on hover (x)').toBeLessThanOrEqual(1);
        expect(Math.abs(before.y - b.number.y), 'the number does not move on hover (y)').toBeLessThanOrEqual(1);
        const over = (a: typeof before, c: typeof before) =>
          a.x < c.x + c.width && c.x < a.x + a.width && a.y < c.y + c.height && c.y < a.y + a.height;
        expect(over(b.number, b.pin), 'the number is not over the pin').toBe(false);
        expect(over(b.number, b.more), 'the number is not over the menu').toBe(false);
        expect(b.pin.x + b.pin.width, 'the pin and the menu stand left of the number').toBeLessThanOrEqual(
          b.number.x + 1,
        );
        expect(b.more.x + b.more.width, 'the menu stands left of the number').toBeLessThanOrEqual(b.number.x + 1);
        await page.mouse.click(b.more.x + b.more.width / 2, b.more.y + b.more.height / 2);
        await expect(
          page.locator('[role="menu"]').first().isVisible(),
          'a press on the menu button opens the menu',
        ).resolves.toBe(true);
        await page.keyboard.press('Escape');
        await row.hover();
        const again = await boxes();
        if (again.number === null) throw new Error('the number link went');
        await page.mouse.click(again.number.x + again.number.width / 2, again.number.y + again.number.height / 2);
        await settled(page, { within: 30_000 });
        expect(new URL(page.url()).pathname, 'a press on the number opens the item').toMatch(/\/agenda\/zoe\/A\d+$/u);
        expect(run.errors).toEqual([]);
      }));

  // Pictures for the look (FY_NUMBERROW_SHOTS_DIR), dark and light, at 1280 (rest, mouse on the row) and 390; and with a finger-sized pointer the
  // number's target grows to the LEFT only: its right edge is the badge's right edge, so it never lies over the next button.
  const variants = [
    {
      name: 'long',
      query:
        'asks=3&title=' +
        encodeURIComponent(
          'Prepare the whole harbour timetable for the autumn season and check every ferry crossing twice',
        ),
    },
    { name: '99plus', query: 'asks=100&title=Tide%20notes' },
    { name: 'pinned', query: 'asks=3&title=Tide%20notes&zoe=pinned' },
    { name: 'helpers', query: 'asks=3&title=Tide%20notes&zoe=helpers' },
  ];
  for (const scheme of ['dark', 'light'] as const)
    for (const width of [1280, 390])
      it(`pictures, ${scheme}, ${width} px`, () =>
        scene.open({ width, height: 844, scheme }, async (page, run) => {
          for (const v of variants) {
            await run.goto(width === 1280 ? `/d/ws/ferrets/zoe/chat?${v.query}` : `/d/ws/ferrets?${v.query}`);
            const row = page.locator('[data-sbar-row="zoe"]').first();
            const link = row.locator('[data-sbar-number-link]').first();
            await link.waitFor({ timeout: 60_000 });
            await page.mouse.move(width - 5, 700);
            await settled(page, { within: 30_000 });
            await run.shot(page, `${scheme}-${width}-${v.name}-rest`);
            if (width === 1280) {
              await row.hover();
              await settled(page, { within: 5_000 });
              await run.shot(page, `${scheme}-${width}-${v.name}-hover`);
            }
            if (width === 390) {
              const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
              const target = await link.boundingBox();
              const badge = await row.locator('[data-sbar-unread]').first().boundingBox();
              if (coarse && target !== null && badge !== null)
                expect(
                  Math.abs(target.x + target.width - (badge.x + badge.width)),
                  'the finger target ends at the badge’s right edge',
                ).toBeLessThanOrEqual(1);
            }
          }
          expect(run.errors).toEqual([]);
        }));
});
