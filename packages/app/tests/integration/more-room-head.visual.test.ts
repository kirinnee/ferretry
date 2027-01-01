/**
 * THE ONE-LINE HEAD OF AN OPEN ITEM, in a real browser over the REAL app: on a phone the head's "…" holds Menu first, then
 * Later (Menu opens the drawer), and no way to the rules (they are a tab of the side panel), and a title wider than the head slides on ONE line (reduced
 * motion: whole, scrolled by hand, never cut with dots). The sizes and the strip are in `more-room.visual.test.ts`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);

const scene = visualScene({
  entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'MENU_LIST',
});

describe('the head of an open item', () => {
  it('on a phone the head’s "…" holds Menu and Later, and no Rules; Menu opens the drawer', async () => {
    await scene.open({ width: 390, height: 844, mode: 'light' }, async (page, run) => {
      await run.goto('/d/ws/agenda/zoe/A1?asks=1&cards=cards-design&rules=1&theme=studio-light');
      await page.waitForSelector('.fy-ask-head [data-ask-more]');
      await settled(page, { within: 30_000 });
      const entries = () =>
        page.evaluate(() =>
          [...document.querySelectorAll('[role="menuitem"]')].map(each => each.textContent?.trim() ?? ''),
        );
      await page.locator('.fy-ask-head [data-ask-more]').click();
      const labels = await entries();
      expect(labels[0], 'Menu is the first entry').toBe('Menu');
      expect(
        labels.filter(label => label.includes('Rules')),
        'the rules are a tab, not an entry here',
      ).toEqual([]);
      expect(labels).toContain('Later');
      await run.shot(page, 'more-room-390-menu');
      await page.getByRole('menuitem', { name: 'Menu' }).click();
      await page.waitForSelector('.fy-drawer--overlay');
    });
  });

  it('a title wider than the head slides on one line; reduced motion has it whole to scroll by hand', async () => {
    for (const reduced of [false, true]) {
      await scene.open(
        { width: 390, height: 844, mode: 'light' },
        async (page, run) => {
          await run.goto('/d/ws/agenda/zoe/A1?asks=1&cards=cards-design-long&theme=studio-light');
          await page.waitForSelector('.fy-ask-head__words');
          await settled(page, { within: 30_000 });
          const read = await page.evaluate(() => {
            const words = document.querySelector<HTMLElement>('.fy-ask-head__words');
            const text = document.querySelector<HTMLElement>('.fy-ask-head__text');
            return {
              slides: words?.hasAttribute('data-slides') ?? false,
              height: Math.round(words?.getBoundingClientRect().height ?? 0),
              wider: (text?.scrollWidth ?? 0) > (words?.clientWidth ?? 0),
              animation: text === null ? '' : getComputedStyle(text).animationName,
              overflowX: words === null ? '' : getComputedStyle(words).overflowX,
            };
          });
          expect(read.wider, 'the title is wider than its box').toBe(true);
          expect(read.height, 'one line, never wrapped').toBeLessThanOrEqual(32);
          if (reduced) {
            expect(read.animation, 'reduced motion: it does not move').toBe('none');
            expect(read.overflowX, 'and is scrolled by hand').toBe('auto');
          } else {
            expect(read.slides).toBe(true);
            expect(read.animation).toContain('fy-ask-title-slide');
          }
          await run.shot(page, `more-room-390-long-title${reduced ? '-reduced' : ''}`);
        },
        { context: { reducedMotion: reduced ? 'reduce' : 'no-preference' } },
      );
    }
  });
});
