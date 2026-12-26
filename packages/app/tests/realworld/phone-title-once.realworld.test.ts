/**
 * J12 (UI pass, 26 Dec 2026): THE PAGE'S NAME STANDS ONCE ON A PHONE. The title bar says "Projects"; the page used to draw "Projects"
 * again 40 px under it. Now a heading that says what the bar says is for screen readers only (clipped to one pixel; the shell marks
 * it, `phone-title-bar.tsx`), on every page, with the bar's words still on screen. Read in a real browser over the real app
 * (`fixtures/mobile-scene.tsx`), Paint dark at 390 x 844, in px: how many headings with the bar's words a person can SEE (0 wanted),
 * and where the first content under the bar begins.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);

const sceneHost = visualScene({
  entry: new URL('../integration/fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'LOOK_PAGES',
});

const PAGES = ['projects', 'settings', 'insights'] as const;

describe('a phone page names itself once (J12)', () => {
  for (const page of PAGES)
    it(`${page}: no heading with the bar's words is seen under the bar, the bar still says them`, () =>
      sceneHost.open({ width: 390, scheme: 'dark' }, async (tab, run) => {
        await run.goto(`/d/ws/${page}?theme=watercolour-dark&style=paint`);
        await tab.waitForSelector('[data-slot="phone-title"]', { timeout: 60_000 });
        await tab.waitForSelector('[data-slot="main"] h1, [data-slot="main"] h2', { timeout: 60_000 });
        await settled(tab, { within: 30_000 });
        const read = await tab.evaluate(() => {
          const bar = document.querySelector('.fy-phone-title__text');
          const words = (bar?.firstChild?.textContent ?? '').trim().toLowerCase();
          const seen = [...document.querySelectorAll('[data-slot="main"] h1, [data-slot="main"] h2')]
            .filter(heading => (heading.textContent ?? '').trim().toLowerCase() === words)
            .map(heading => {
              const box = heading.getBoundingClientRect();
              return { tag: heading.tagName, width: Math.round(box.width), height: Math.round(box.height) };
            });
          const barBox = document.querySelector('[data-slot="phone-title"]')?.getBoundingClientRect();
          const first = [...document.querySelectorAll('[data-slot="main"] :is(p, button, a, h2, h3, h4)')].find(
            node => node.getBoundingClientRect().height > 2,
          );
          return {
            words,
            barBottom: Math.round(barBox?.bottom ?? -1),
            firstContentTop: Math.round(first?.getBoundingClientRect().top ?? -1),
            seen,
          };
        });
        process.stdout.write(`J12 ${page}: ${JSON.stringify(read)}\n`);
        expect(read.words, 'the bar names the page').not.toBe('');
        expect(read.seen.length, 'the page has its heading in the document, for screen readers').toBeGreaterThan(0);
        for (const heading of read.seen)
          expect(
            heading.width <= 1 && heading.height <= 1,
            `${heading.tag} "${read.words}" is ${heading.width} x ${heading.height} px: it must be 1 x 1 (screen readers only)`,
          ).toBe(true);
        await run.shot(tab, `390-${page}`);
        expect(run.errors).toEqual([]);
      }));
});
