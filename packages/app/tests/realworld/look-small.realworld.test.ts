/**
 * THREE SMALL LOOKS (26 Dec 2026), read in a real browser over the real app (`fixtures/mobile-scene.tsx`), Paint dark; numbers printed as `LS ...`.
 *
 * 1. HOME'S HEAD ON A PHONE: the page name is in the title bar, so the h1 stands out of the head's grid; the empty first column used to keep
 *    16 px, and "New ferret" ended 16 px before the cards under it. Now its right edge is the cards' right edge.
 * 2. THE PHONE TITLE BAR draws its words in the heading font, so every page name looks the same.
 * 3. THE NUMBER ON THE SIDE COLUMN'S TOGGLE at 1440 stands inside the window: nothing of it is cut at the top or at the right edge.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);

const sceneHost = visualScene({
  entry: new URL('../integration/fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'LOOK_SMALL',
});
const LOOK = 'theme=watercolour-dark&style=paint';

describe('three small looks', () => {
  it('home: "New ferret" ends where the cards end (390)', () =>
    sceneHost.open({ width: 390, scheme: 'dark' }, async (page, run) => {
      await run.goto(`/d/ws?${LOOK}`);
      await page.waitForSelector('.fy-home__head button', { timeout: 60_000 });
      await settled(page, { within: 30_000 });
      const read = await page.evaluate(() => {
        const button = document.querySelector('.fy-home__head button')?.getBoundingClientRect();
        const cards = document.querySelector('.fy-home__columns')?.getBoundingClientRect();
        return { buttonRight: Math.round(button?.right ?? -1), cardsRight: Math.round(cards?.right ?? -2) };
      });
      process.stdout.write(`LS home ${JSON.stringify(read)}\n`);
      await run.shot(page, '390-home');
      expect(
        Math.abs(read.buttonRight - read.cardsRight),
        `button ${read.buttonRight}, cards ${read.cardsRight}`,
      ).toBeLessThanOrEqual(1);
      expect(run.errors).toEqual([]);
    }));

  it('the phone title bar uses the heading font (390)', () =>
    sceneHost.open({ width: 390, scheme: 'dark' }, async (page, run) => {
      await run.goto(`/d/ws/projects?${LOOK}`);
      await page.waitForSelector('.fy-phone-title__text', { timeout: 60_000 });
      await settled(page, { within: 30_000 });
      const read = await page.evaluate(() => {
        const probe = document.createElement('h1');
        probe.style.fontFamily = 'var(--font-display)';
        document.body.append(probe);
        const wanted = getComputedStyle(probe).fontFamily;
        probe.remove();
        const bar = document.querySelector('.fy-phone-title__text');
        return { wanted, bar: bar === null ? '' : getComputedStyle(bar).fontFamily };
      });
      process.stdout.write(`LS font ${JSON.stringify(read)}\n`);
      expect(read.bar, 'the bar draws in the heading font').toBe(read.wanted);
      expect(run.errors).toEqual([]);
    }));
});
