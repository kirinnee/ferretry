/**
 * "Who wrote to whom" as the Pack page hosts it, in a real browser: closed until opened and remembered, a lifeline per ferret with
 * neighbouring colours that differ, arrows (dashed when they did not arrive) with the outcome in words, a list on a phone, the
 * honest cap and limits on screen, and nothing wider than the screen. Screenshots: `FY_PACK_MESSAGES_SHOTS_DIR`.
 */
import { describe, expect, it } from 'bun:test';
import { cells, settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/pack-messages-scene.tsx', from: import.meta.dir, shots: 'PACK_MESSAGES' });
const MATRIX = [
  { width: 390, scheme: 'light' },
  { width: 1280, scheme: 'dark' },
  { width: 390, scheme: 'dark' },
  { width: 1280, scheme: 'light' },
] as const;
const PAINT = '&style=paint&palette=watercolour&mode=light';

describe('Who wrote to whom on the Pack page', () => {
  for (const cell of cells(MATRIX)) {
    const phone = cell.width < 600;
    it.concurrent(`starts closed, then draws ${phone ? 'a list' : 'the diagram'} that fits (${cell.width}, ${cell.scheme})`, () =>
      scene.open(cell, async (page, run) => {
        await run.goto(`/?theme=studio-${cell.scheme}`);
        await page.waitForSelector('[data-pack-messages]');
        await settled(page);
        expect(await page.getAttribute('[data-pack-messages-toggle]', 'aria-expanded')).toBe('false');
        expect(await page.evaluate(() => window.__calls.some(call => call.route.endsWith('/pack/messages')))).toBe(
          false,
        );
        await run.shot(page, `${cell.width}-${cell.scheme}-closed`, { fullPage: true });
        await page.click('[data-pack-messages-toggle]');
        await page.waitForSelector(phone ? '[data-pack-messages-list]' : '[data-pack-messages-board]');
        await settled(page);
        expect(await page.evaluate(() => window.__calls.filter(call => call.route.endsWith('/pack/messages')))).toEqual(
          [{ route: 'GET /v1/ferrets/:ferretId/pack/messages', query: { limit: '200' } }],
        );
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        const words = await page.locator('[data-pack-messages]').innerText();
        expect(words).toContain(
          'Messages from a pack member to someone outside the pack, and messages to an archived helper, are not drawn.',
        );
        if (phone) {
          expect(await page.locator('[data-pack-messages-list] li').count()).toBe(7);
          expect(words).toContain('ines → wren');
          expect(words).toContain('not delivered');
        } else {
          expect(await page.locator('[data-pack-message]').count()).toBe(7);
          const colours = await page.evaluate(() =>
            [...document.querySelectorAll('[data-pack-messages-line] circle')].map(
              circle => getComputedStyle(circle).fill,
            ),
          );
          expect(colours).toHaveLength(6);
          for (const [index, colour] of colours.entries()) expect(colour).not.toBe(colours[index + 1]);
          // Every time and outcome word sits inside ONE gap between two lifelines, so no word lies on a line.
          const crossing = await page.evaluate(() => {
            const lines = [...document.querySelectorAll('.fy-pm-body > line')].map(line =>
              Number(line.getAttribute('x1')),
            );
            const body = document.querySelector('.fy-pm-body') as SVGElement;
            const scaleX = body.getBoundingClientRect().width / Number(body.getAttribute('width'));
            const left = body.getBoundingClientRect().left;
            return [...document.querySelectorAll('.fy-pm-body text')].filter(text => {
              const box = text.getBoundingClientRect();
              return lines.some(x => left + x * scaleX > box.left + 1 && left + x * scaleX < box.right - 1);
            }).length;
          });
          expect(crossing).toBe(0);
          // A dashed arrow, and its words beside it, for what did not arrive.
          expect(
            await page.locator('[data-outcome="not-delivered"] line').first().getAttribute('stroke-dasharray'),
          ).not.toBeNull();
          expect(words).toContain('may have landed');
          // The board scrolls inside the panel, never past it.
          const board = await page.locator('[data-pack-messages-board]').boundingBox();
          expect((board?.x ?? 0) + (board?.width ?? 0)).toBeLessThanOrEqual(cell.width + 1);
        }
        await run.shot(page, `${cell.width}-${cell.scheme}-open`, { fullPage: true });
        expect(run.errors).toEqual([]);
      }));
  }

  it.concurrent('keeps the choice, filters to two ferrets, says what it is when empty, caps a long run and reads in the paint look', async () => {
    await scene.open({ width: 1280, scheme: 'light' }, async (page, run) => {
      await run.goto('/?theme=studio-light&open=1');
      await page.waitForSelector('[data-pack-messages-board]');
      await settled(page);
      for (const [pick, name] of [
        ['[data-pack-messages-first]', 'ines'],
        ['[data-pack-messages-second]', 'wren'],
      ] as const) {
        await page.click(`${pick} button`);
        await page.getByRole('option', { name, exact: true }).click();
      }
      await settled(page);
      expect(await page.locator('[data-pack-message]').count()).toBe(2);
      expect(await page.locator('[data-pack-messages-line]').count()).toBe(2);
      await run.shot(page, '1280-light-filtered', { fullPage: true });
      await page.reload();
      await page.waitForSelector('[data-pack-messages-board]');
      expect(await page.getAttribute('[data-pack-messages-toggle]', 'aria-expanded')).toBe('true');
    });
    await scene.open({ width: 1280, scheme: 'light' }, async (page, run) => {
      await run.goto('/?theme=studio-light&open=1&empty=1');
      await page.waitForSelector('[data-pack-messages-empty]');
      expect(await page.locator('[data-pack-messages-empty]').innerText()).toContain('fy send <name>');
      await run.shot(page, '1280-light-empty', { fullPage: true });
    });
    await scene.open({ width: 1280, scheme: 'light' }, async (page, run) => {
      await run.goto('/?theme=studio-light&open=1&many=1');
      await page.waitForSelector('[data-pack-messages-cap]');
      expect(await page.locator('[data-pack-messages-cap]').innerText()).toBe(
        'Showing the newest 100 of 120 messages.',
      );
      // It opens on the NEWEST message (scrolled to the bottom), and the names stay at the top as the messages scroll under them.
      const scrolled = await page.evaluate(
        () => (document.querySelector('[data-pack-messages-board]') as HTMLElement).scrollTop,
      );
      expect(scrolled).toBeGreaterThan(0);
      await run.shot(page, '1280-light-long-newest', { fullPage: true });
      await page.evaluate(() => {
        const board = document.querySelector('[data-pack-messages-board]') as HTMLElement;
        board.scrollTop = board.scrollTop - 700;
      });
      await settled(page);
      const board = await page.locator('[data-pack-messages-board]').boundingBox();
      const head = await page.locator('.fy-pm-head').boundingBox();
      expect(Math.abs((head?.y ?? -1) - (board?.y ?? -2))).toBeLessThan(2);
      await run.shot(page, '1280-light-long-scrolled', { fullPage: true });
      await page.click('[aria-label="Zoom in"]');
      await settled(page);
      await run.shot(page, '1280-light-long', { fullPage: true });
    });
    for (const width of [390, 1280]) {
      await scene.open({ width, scheme: 'light' }, async (page, run) => {
        await run.goto(`/?open=1${PAINT}`);
        await page.waitForSelector('[data-pack-messages-toggle]');
        await page.waitForSelector(width < 600 ? '[data-pack-messages-list]' : '[data-pack-messages-board]');
        await settled(page);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        await run.shot(page, `${width}-paint-open`, { fullPage: true });
        expect(run.errors).toEqual([]);
      });
    }
  });
});
