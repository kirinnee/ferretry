/** The head of a design in a real browser: its version and its title on ONE line, and a title that is too long for a phone gives way. */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: '../../realworld/app/fixtures/design-pages-scene.tsx', from: import.meta.dir });

describe('the head of a design', () => {
  const read = async (width: number) => {
    let seen = { title: '', apart: -1, high: -1, side: -1 };
    await scene.open({ width, scheme: 'light' }, async (page, run) => {
      await run.goto('/?theme=studio-light&open=when');
      await page.waitForSelector('.fy-work-doc__text .fy-hm h2');
      await settled(page);
      seen = await page.evaluate(() => {
        const box = (what: string): DOMRect => (document.querySelector(what) as HTMLElement).getBoundingClientRect();
        const middle = (what: string): number => box(what).y + box(what).height / 2;
        return {
          title: getComputedStyle(document.querySelector('.fy-work-doc__title') as HTMLElement).visibility,
          apart: Math.round(Math.abs(middle('.fy-work-state .kt-badge') - middle('.fy-work-doc__title'))),
          high: Math.round(box('.fy-work-doc__title').height),
          side: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      expect(run.errors).toEqual([]);
    });
    return seen;
  };

  it('has the version and the title on one line; on a phone a title that does not fit gives way', async () => {
    const wide = await read(732);
    expect(wide.title).toBe('visible');
    expect(wide.apart, 'px between the middles of the two').toBeLessThanOrEqual(4);
    expect((await read(390)).title).toBe('hidden');
  });
});
