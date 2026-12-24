/** The Agenda inbox on a phone: a row answers on its face, a changed round is refused, and a cut read says n+. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/places-scene.tsx', from: import.meta.dir });

describe('the agenda inbox (phone)', () => {
  it('answers on its face, refuses a changed round, and shows n+ for a cut read', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      await run.goto('/?theme=studio-light&place=inbox&cut=1&stale=1&money=1');
      await page.waitForSelector('[data-ask="A6"] [data-row-answer]');
      await page.waitForSelector('[data-ask="A7"] [data-row-answer]');
      expect(await page.textContent('[data-ask="A6"] [data-row-answer]')).toBe('Got it');
      expect(await page.textContent('[data-ask="A7"] [data-row-answer]')).toBe('Use default');
      expect(
        await page.textContent('[data-place="inbox"] [data-place-count]'),
        'a cut read never shows an exact-looking number',
      ).toMatch(/^\d+\+$/u);
      // The writer rewrote A7's round after it was drawn: the tap sends nothing and says so.
      await page.click('[data-ask="A7"] [data-row-answer]');
      await page.waitForSelector('[data-ask="A7"] [data-row-refused]');
      expect(await page.textContent('[data-ask="A7"] [data-row-refused]')).toBe('This changed. Open it to answer.');
      await settled(page);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        'nothing scrolls sideways',
      ).toBe(true);
      expect(run.errors).toEqual([]);
      // The old checks stay first. Open the real item, then its own scrolling sheet reaches all three tasks and the final choice.
      await page.click('[data-ask="A8"]');
      await page.locator('[data-money-leave]').scrollIntoViewIfNeeded();
      const money = await page.evaluate(() => {
        const card = document.querySelector('[data-ask-card="money"]')!;
        const sheet = document.querySelector('.fy-ask-sheet')!;
        sheet.scrollTop = sheet.scrollHeight;
        const bounds = card.getBoundingClientRect();
        const last = card.lastElementChild!.getBoundingClientRect();
        const button = card.querySelector('[data-money-leave]')!;
        const leave = button.getBoundingClientRect();
        const frame = sheet.getBoundingClientRect();
        const innerLeft =
          bounds.left +
          parseFloat(getComputedStyle(card).borderLeftWidth) +
          parseFloat(getComputedStyle(card).paddingLeft);
        const markersInside = [...card.querySelectorAll('ol li')].every((item, i) => {
          const css = getComputedStyle(item);
          const ctx = document.createElement('canvas').getContext('2d')!;
          ctx.font = css.font;
          const markerX =
            item.getBoundingClientRect().left -
            (css.listStylePosition === 'inside' ? 0 : ctx.measureText(`${i + 1}. `).width);
          return markerX >= innerLeft;
        });
        const hit = document.elementFromPoint(leave.x + leave.width / 2, leave.y + leave.height / 2);
        return {
          runs: card.querySelectorAll('[data-money-run]').length,
          lastInside: last.bottom <= bounds.bottom,
          markersInside,
          heights: [...card.querySelectorAll('button')]
            .filter(each => !each.closest('details:not([open])'))
            .map(each => each.getBoundingClientRect().height),
          scrolling: sheet.scrollHeight > sheet.clientHeight && sheet.scrollTop > 0,
          reachable:
            leave.top >= frame.top &&
            leave.bottom <= Math.min(frame.bottom, innerHeight) &&
            hit?.closest('button') === button,
          horizontal: document.documentElement.scrollWidth <= innerWidth,
        };
      });
      expect(money.runs).toBe(3);
      expect(money.lastInside).toBe(true);
      expect(money.heights.every(height => height >= 44 && height <= 56)).toBe(true);
      expect(money.markersInside).toBe(true);
      expect(money.scrolling).toBe(true);
      expect(money.reachable).toBe(true);
      expect(money.horizontal).toBe(true);
      expect(run.errors).toEqual([]);
    }));
});
