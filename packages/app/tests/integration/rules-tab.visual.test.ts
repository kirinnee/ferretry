/**
 * RULES, A TAB LIKE EVERY OTHER, in a real browser over the REAL app: "+" lists it, it opens beside the chat (or in the chat's place on a phone), twenty
 * rules, the new ones on top, scroll in it with nothing sideways, Change opens its field where it can be pressed, and a damaged file marks the
 * tab without anybody opening it. Nothing of the rules stands in the ferret's Options.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';
import { ruleRows } from '../support/browser/rule-rows.ts';

setDefaultTimeout(120_000);

const scene = visualScene({
  entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'MENU_LIST',
});

const SIZES = [
  { width: 390, height: 844, mode: 'light', theme: 'studio-light' },
  { width: 1280, height: 800, mode: 'dark', theme: 'studio-dark' },
] as const;

describe('the Rules tab', () => {
  it('opens at "+", holds twenty rules at 390 and 1280, and is marked when the file is damaged', async () => {
    // Three pages of their own, side by side: none needs what another did, and the file takes the time of the slowest.
    const twenty = async (cell: (typeof SIZES)[number]): Promise<void> => {
      const where = String(cell.width);
      await scene.open({ width: cell.width, height: cell.height, mode: cell.mode }, async (page, run) => {
        await run.goto(`/d/ws/ferrets/zoe/chat?rules=20&theme=${cell.theme}`);
        if (cell.width > 768) await page.locator('[data-side-toggle]').first().click();
        await page.getByRole('button', { name: 'New tab' }).first().click();
        await page.getByRole('menuitem', { name: 'Rules', exact: true }).click();
        await page.waitForSelector('[data-ferret-rules] [data-rule]');
        await settled(page, { within: 30_000 });
        const read = await page.evaluate(() => {
          const tab = document.querySelector<HTMLElement>('[data-ferret-rules]');
          let scroller: HTMLElement | null = tab;
          while (scroller !== null && scroller.scrollHeight <= scroller.clientHeight + 1)
            scroller = scroller.parentElement;
          const cards = [...document.querySelectorAll<HTMLElement>('[data-rule]')];
          return {
            cards: cards.length,
            sideways: cards.some(card => card.scrollWidth > card.clientWidth + 1),
            page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            rolls: scroller !== null && ['auto', 'scroll'].includes(getComputedStyle(scroller).overflowY),
            sheet: document.querySelector('[data-bottom-sheet]:not([aria-hidden])') !== null,
            small: [...document.querySelectorAll<HTMLElement>('[data-rule-acts] button')].filter(
              button => button.getBoundingClientRect().height < 44,
            ).length,
            approved: cards.some(card =>
              card.querySelector('[data-rule-about]')?.textContent?.includes('Approved by you'),
            ),
            overlaps: cards.flatMap(card =>
              [...card.querySelectorAll('[data-rule-about] > *')].flatMap(label =>
                [...card.querySelectorAll('[data-rule-acts] button')]
                  .filter(button => {
                    const a = label.getBoundingClientRect();
                    const b = button.getBoundingClientRect();
                    return (
                      a.width > 0 &&
                      a.height > 0 &&
                      b.width > 0 &&
                      b.height > 0 &&
                      a.left < b.right &&
                      b.left < a.right &&
                      a.top < b.bottom &&
                      b.top < a.bottom
                    );
                  })
                  .map(button => `${card.getAttribute('data-rule')}: ${label.textContent} / ${button.textContent}`),
              ),
            ),
          };
        });
        expect(read, `${where}: the tab`).toEqual({
          cards: 20,
          sideways: false,
          page: 0,
          rolls: true,
          sheet: false,
          small: 0,
          approved: true,
          overlaps: [],
        });
        expect(
          await page.locator('[data-ferret-rules]').evaluate(ruleRows),
          `${where}: one layout for every rule`,
        ).toEqual({ above: [], misaligned: [] });
        await run.shot(page, `rules-tab-${where}`);
        const lines = await page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>('[data-rule-about]')].map(about =>
            Math.round(about.clientHeight / Number.parseFloat(getComputedStyle(about).lineHeight)),
          ),
        );
        expect(
          Math.max(...lines),
          `${where}: number and writer, then the day, and nothing on a third line`,
        ).toBeLessThan(3);
        await page.locator('[data-rules-in-force] h3').evaluate(heading => heading.scrollIntoView({ block: 'start' }));
        await settled(page, { within: 30_000 });
        await run.shot(page, `rules-tab-${where}-in-force`);
        const last = page.locator('[data-rule="R12"]');
        await last.getByRole('button', { name: 'Change' }).click();
        await last.locator('textarea').waitFor({ state: 'visible' });
        // The last rule stands at the foot of the tab: its Save and Cancel must be whole on the screen, not under its edge.
        const under = await last.locator('form button').evaluateAll(buttons =>
          buttons.map(button => {
            const box = button.getBoundingClientRect();
            const top = document.elementFromPoint(box.left + box.width / 2, box.bottom - 2);
            return box.bottom <= window.innerHeight && top !== null && button.contains(top);
          }),
        );
        expect(under, `${where}: Save and Cancel are whole on the screen`).toEqual([true, true]);
        await run.shot(page, `rules-tab-${where}-change`);
      });
    };
    const damaged = scene.open({ width: 390, height: 844, mode: 'light' }, async (page, run) => {
      await run.goto('/d/ws/ferrets/zoe/chat?rules=damaged&theme=studio-light');
      await page.waitForSelector('[data-tab-status="error"]');
      const tab = page.getByRole('tab', { name: 'Rules' });
      expect(await tab.count(), 'the tab stands there by itself').toBe(1);
      expect(await page.getByRole('button', { name: 'Close Rules' }).count(), 'and can be closed like the others').toBe(
        1,
      );
      await run.shot(page, 'rules-tab-390-damaged-shut');
      await tab.click();
      await page.waitForSelector('[data-rules-damaged]');
      expect(await page.locator('[data-tab-status="error"]').count(), 'opening it is no answer: the mark stays').toBe(
        1,
      );
      await run.shot(page, 'rules-tab-390-damaged');
    });
    await Promise.all([...SIZES.map(twenty), damaged]);
  });
});
