/** The context view of a pack on a phone, in Practical and in Cool: it opens, and a citation opens the evidence it carries in place, with nothing outside the panel. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/context-scene.tsx', from: import.meta.dir });

describe('Context view (phone)', () => {
  it('opens, and a citation shows its evidence in place while the panel still fits', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      await run.goto('/?scene=pack&theme=studio-light');
      await page.waitForSelector('[data-context-panel] .ctx-kpis, [data-context-panel] .ctx-cap');
      // Every section starts closed: a person opens them with the page's one "Open all".
      await page.locator('[data-fold-open-all]').click();
      await settled(page);
      const outside = () =>
        page.evaluate(() => {
          const panel = (document.querySelector('[data-context-panel]') as HTMLElement).getBoundingClientRect();
          const sideways = document.documentElement.scrollWidth - document.documentElement.clientWidth;
          const out = [...document.querySelectorAll<HTMLElement>('[data-context-panel] *')].filter(el => {
            const box = el.getBoundingClientRect();
            return (
              el.closest('.ctx-scope') === null &&
              box.width > 1 &&
              box.height > 1 &&
              (box.right > panel.right + 1 || box.left < panel.left - 1)
            );
          });
          return { sideways, outside: out.map(el => (el.textContent ?? '').trim().slice(0, 30)) };
        });
      expect(await outside()).toEqual({ sideways: 0, outside: [] });
      await page.locator('[data-context-citation]').first().click();
      await page.waitForSelector('[data-context-evidence]');
      expect(await page.locator('[data-context-evidence]').textContent()).toContain('read again');
      expect(await outside()).toEqual({ sideways: 0, outside: [] });
      // Cool draws more on the same page, and it must fit the phone just as well.
      await page.locator('[data-segment="cool"]').click();
      await page.waitForSelector('[data-donut]');
      await settled(page);
      expect(await outside()).toEqual({ sideways: 0, outside: [] });
      expect(run.errors).toEqual([]);
    }));
});
