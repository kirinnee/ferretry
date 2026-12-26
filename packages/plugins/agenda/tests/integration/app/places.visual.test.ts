/** The Agenda inbox on a phone: a row answers on its face, a changed round is refused, and a cut read says n+. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/places-scene.tsx', from: import.meta.dir });

describe('the agenda inbox (phone)', () => {
  it('answers on its face, refuses a changed round, and shows n+ for a cut read', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      await run.goto('/?theme=studio-light&place=inbox&cut=1&stale=1');
      await page.waitForSelector('[data-ask="A6"] [data-row-answer]');
      await page.waitForSelector('[data-ask="A7"] [data-row-answer]');
      expect(await page.textContent('[data-ask="A6"] [data-row-answer]')).toBe('Got it');
      expect(await page.textContent('[data-ask="A7"] [data-row-answer]')).toBe('Use default');
      expect(
        await page.textContent('[data-place="inbox"] [data-place-count]'),
        'a cut read never shows an exact-looking number',
      ).toMatch(/^\d+\+$/u);
      // The writer rewrote A7's round after it was drawn: the machine refuses the tap, and the row is back with the reason.
      await page.click('[data-ask="A7"] [data-row-answer]');
      await page.waitForSelector('[data-ask="A7"] [data-row-refused]');
      expect(await page.textContent('[data-ask="A7"] [data-row-refused]')).toBe(
        'Your answer did not count: this changed in the meantime. Look at it again.',
      );
      await settled(page);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        'nothing scrolls sideways',
      ).toBe(true);
      expect(run.errors).toEqual([]);
    }));

  it('shows the whole number on a place’s tab', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      await run.goto('/?theme=studio-light&place=inbox');
      await page.waitForSelector('[data-place="inbox"] [data-place-count]');
      await settled(page);
      const cut = await page.evaluate(() =>
        [...document.querySelectorAll('[data-places-nav] [data-place]')].flatMap(tab => {
          const box = tab.getBoundingClientRect();
          const nav = (tab.parentElement as HTMLElement).getBoundingClientRect();
          return [...tab.querySelectorAll('span')].flatMap(part => {
            const inner = part.getBoundingClientRect();
            const inside =
              inner.top >= Math.max(box.top, nav.top) && inner.bottom <= Math.min(box.bottom, nav.bottom) + 0.5;
            return inside ? [] : [`${tab.getAttribute('data-place')}: ${part.textContent}`];
          });
        }),
      );
      expect(cut).toEqual([]);
      expect(run.errors).toEqual([]);
    }));
});
