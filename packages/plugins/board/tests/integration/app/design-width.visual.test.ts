/** A design of several pages in a real browser, by the width of its own view: the list of pages is a column only where the text keeps its width next to it. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: '../../realworld/app/fixtures/design-pages-scene.tsx', from: import.meta.dir });

/** The scene's own room around the document: 16px at both sides. */
const ROOM = 32;

describe('the pages of a design and the width of its text', () => {
  const read = async (width: number, more = '') => {
    let seen = { list: false, menu: false, comments: false, text: 0, side: 0 };
    await scene.open({ width: width + ROOM, scheme: 'light' }, async (page, run) => {
      await run.goto(`/?theme=studio-light&open=when${more}`);
      await page.waitForSelector('.fy-work-doc__text .fy-hm h2');
      await settled(page);
      seen = await page.evaluate(() => {
        const shown = (what: string): DOMRect | undefined =>
          [...document.querySelectorAll(what)].find(each => each.getClientRects().length > 0)?.getBoundingClientRect();
        return {
          list: shown('nav.fy-work-doc__pages') !== undefined,
          menu: shown('.fy-work-doc__menu') !== undefined,
          comments: shown('.fy-work-doc__beside') !== undefined,
          text: Math.round(shown('.fy-work-doc__text')?.width ?? 0),
          side: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      expect(run.errors).toEqual([]);
    });
    return seen;
  };

  it('gives the text the whole width, and the pages a menu button, until 640px are left beside the list', async () => {
    for (const width of [358, 700, 879]) {
      const seen = await read(width);
      expect(seen, `at ${String(width)}`).toMatchObject({ list: false, menu: true, text: width, side: 0 });
    }
    for (const width of [880, 1100]) {
      const seen = await read(width);
      expect(seen, `at ${String(width)}`).toMatchObject({ list: true, menu: false, side: 0 });
      expect(seen.text, `the text at ${String(width)}`).toBeGreaterThanOrEqual(640);
    }
  });

  it('keeps comments beside the text and puts the list behind the button until there is room for all three', async () => {
    const some = await read(1000, '&comments=1');
    expect(some).toMatchObject({ list: false, menu: true, comments: true, side: 0 });
    expect(some.text).toBeGreaterThanOrEqual(640);
    const all = await read(1170, '&comments=1');
    expect(all).toMatchObject({ list: true, menu: false, comments: true, side: 0 });
    expect(all.text).toBeGreaterThanOrEqual(630);
  });
});
