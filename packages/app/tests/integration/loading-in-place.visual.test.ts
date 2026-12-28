/**
 * A LOADER SITS IN THE MIDDLE OF THE PART IT LOADS, in a real browser over fake data (`fixtures/loading-in-place-scene.tsx`): the
 * owner's "when loading context etc, can you center the loader so it makes sense that each component is properly loading?".
 * ONE test line (the browser-test brake counts lines that open a test): it walks three boxes at 390 and at 1280, one row per look, because only a browser can measure a middle.
 *
 *   side    the shown panel of the side column: the loader's middle is the middle of the box, both ways, within 4px; it starts under the
 *           panel's header and fills down to the box's end; the box does not scroll; when the content comes the header stays put
 *   free    a box with no height of its own: the loader holds a small minimum (and no more), is centred across the box, and the box
 *           does not scroll
 *   deep    the loader sits one box DEEPER than the panel's root (a list pane in a column, as Processes and Files draw it): still the middle
 *   long    a PAGE loader whose wait is long: the sentence and its button come under the words, and nothing above them moves
 *
 * Set `FY_LOADERS_SHOTS_DIR` to keep `<viewport>-<theme>-<case>.png`.
 */
import { expect, it, setDefaultTimeout } from 'bun:test';
import type { Page } from 'playwright-core';
import { visualScene } from '../support/browser/index.ts';

setDefaultTimeout(180_000);

const scene = visualScene({ entry: 'fixtures/loading-in-place-scene.tsx', from: import.meta.dir, shots: 'LOADERS' });

const LOOKS = [
  { name: '390-light', width: 390, height: 844, scheme: 'light' as const },
  { name: '1280-dark', width: 1280, height: 800, scheme: 'dark' as const },
];
const TOLERANCE_PX = 4;

interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}
interface Measured {
  readonly loader: Box;
  readonly orb: Box;
  readonly words: Box;
  readonly box: Box;
  readonly head: Box | null;
  readonly count: number;
  readonly scrolls: boolean;
}
/** The loader's own content (orb and words), the box it fills, and what else is in it. */
const measure = async (page: Page): Promise<Measured> => {
  const got = await page.evaluate(() => {
    const rect = (element: Element | null) => {
      const r = element?.getBoundingClientRect();
      return r === undefined ? null : { x: r.x, y: r.y, w: r.width, h: r.height };
    };
    const loader = document.querySelector('[data-loading="panel"]');
    const box = document.querySelector('[data-box]');
    return {
      loader: rect(loader),
      orb: rect(loader?.querySelector('.fy-loading__orb') ?? null),
      words: rect(loader?.querySelector('.fy-loading__label') ?? null),
      box: rect(box),
      head: rect(document.querySelector('[data-head]')),
      count: document.querySelectorAll('[data-loading="panel"]').length,
      scrolls: box === null ? false : box.scrollHeight > box.clientHeight + 1 || box.scrollWidth > box.clientWidth + 1,
    };
  });
  if (got.loader === null || got.orb === null || got.words === null || got.box === null) throw new Error('no loader');
  return { ...got, loader: got.loader, orb: got.orb, words: got.words, box: got.box };
};
const middleOf = (orb: Box, words: Box) => ({
  x: (Math.min(orb.x, words.x) + Math.max(orb.x + orb.w, words.x + words.w)) / 2,
  y: (orb.y + Math.max(orb.y + orb.h, words.y + words.h)) / 2,
});

// One row per look, each on its own page (`scene.open`): the two looks read nothing from each other, so they run beside each other.
for (const look of LOOKS) {
  it.concurrent(`a first read is a loader in the middle of its part, at ${look.name}`, async () => {
    const url = (name: string, extra = '') => `/?theme=studio-${look.scheme}&case=${name}${extra}`;
    await scene.open(look, async (page, run) => {
      // side: the panel of the side column, with a header above the loader.
      await run.goto(url('side'));
      await page.waitForSelector('[data-loading="panel"]');
      const side = await measure(page);
      const middle = middleOf(side.orb, side.words);
      expect(Math.abs(middle.x - (side.box.x + side.box.w / 2))).toBeLessThanOrEqual(TOLERANCE_PX);
      expect(Math.abs(middle.y - (side.loader.y + side.loader.h / 2))).toBeLessThanOrEqual(TOLERANCE_PX);
      expect(side.head).not.toBeNull();
      expect(side.loader.y).toBeGreaterThanOrEqual((side.head?.y ?? 0) + (side.head?.h ?? 0));
      expect(side.loader.y + side.loader.h).toBeGreaterThan(side.box.y + side.box.h - 24);
      expect(side.scrolls).toBe(false);
      await page.waitForTimeout(700);
      await run.shot(page, `${look.name}-side-loading`);
      await run.goto(url('side', '&done=1'));
      await page.waitForSelector('[data-content]');
      const after = await measure(page).catch(() => null);
      expect(after).toBeNull();
      const headAfter = await page.evaluate(() => {
        const r = document.querySelector('[data-head]')?.getBoundingClientRect();
        return r === undefined ? null : { x: r.x, y: r.y };
      });
      if (side.head === null) throw new Error('the head is drawn while the side loads');
      expect(headAfter).toEqual({ x: side.head.x, y: side.head.y });

      // free: no height of its own.
      await run.goto(url('free'));
      await page.waitForSelector('[data-loading="panel"]');
      const free = await measure(page);
      expect(free.loader.h).toBeGreaterThanOrEqual(100);
      expect(free.loader.h).toBeLessThanOrEqual(180);
      const freeMiddle = middleOf(free.orb, free.words);
      expect(Math.abs(freeMiddle.x - (free.loader.x + free.loader.w / 2))).toBeLessThanOrEqual(TOLERANCE_PX);
      expect(Math.abs(freeMiddle.y - (free.loader.y + free.loader.h / 2))).toBeLessThanOrEqual(TOLERANCE_PX);
      expect(free.scrolls).toBe(false);
      await page.waitForTimeout(700);
      await run.shot(page, `${look.name}-free-loading`);

      // deep: the loader's parent is a list pane inside the root column, not the root itself.
      await run.goto(url('deep'));
      await page.waitForSelector('[data-loading="panel"]');
      const deep = await measure(page);
      const deepMiddle = middleOf(deep.orb, deep.words);
      const pane = await page.evaluate(() => {
        const r = document.querySelector('[data-pane]')?.getBoundingClientRect();
        return r === undefined ? null : { x: r.x, y: r.y, w: r.width, h: r.height };
      });
      expect(pane).not.toBeNull();
      expect(Math.abs(deepMiddle.y - ((pane?.y ?? 0) + (pane?.h ?? 0) / 2))).toBeLessThanOrEqual(TOLERANCE_PX);
      expect(Math.abs(deepMiddle.x - ((pane?.x ?? 0) + (pane?.w ?? 0) / 2))).toBeLessThanOrEqual(TOLERANCE_PX);
      expect(deep.scrolls).toBe(false);
      await page.waitForTimeout(700);
      await run.shot(page, `${look.name}-deep-loading`);

      // page: this box is a COPY of the pull request and issue pages' layout (the two classes `min-h-full grid-rows-[auto_1fr]` they add while
      // they wait), written out as inline styles: it stays green if the real page loses those classes, which only a probe of the real page sees.
      // page: a scrolling `main` with a header row and the loader's row under it, as the pull request and issue pages draw it.
      await run.goto(url('page'));
      await page.waitForSelector('[data-loading="panel"]');
      const whole = await measure(page);
      const wholeMiddle = middleOf(whole.orb, whole.words);
      expect(Math.abs(wholeMiddle.y - (whole.loader.y + whole.loader.h / 2))).toBeLessThanOrEqual(TOLERANCE_PX);
      expect(Math.abs(wholeMiddle.x - (whole.loader.x + whole.loader.w / 2))).toBeLessThanOrEqual(TOLERANCE_PX);
      // It takes what the header leaves: its bottom is the page's bottom (less the page's own padding).
      expect(whole.loader.y + whole.loader.h).toBeGreaterThan(whole.box.y + whole.box.h - 24);
      expect(whole.scrolls).toBe(false);
      await page.waitForTimeout(700);
      await run.shot(page, `${look.name}-page-loading`);

      // long: the sentence of a long wait hangs under the words, so the mark and the words keep their place to the pixel.
      await run.goto(url('long'));
      const still = async () =>
        await page.evaluate(() =>
          ['.fy-loading__orb', '.fy-loading__label'].map(part => {
            const r = document.querySelector(part)?.getBoundingClientRect();
            return r === undefined ? null : { x: r.x, y: r.y };
          }),
        );
      await page.waitForSelector('[data-loading="page"]');
      const alone = await still();
      expect(alone).not.toContain(null);
      expect(await page.locator('[data-long-wait]').count()).toBe(0);
      await page.evaluate(() => (window as unknown as { fyLongWait: () => void }).fyLongWait());
      await page.waitForSelector('[data-long-wait] button');
      expect(await still()).toEqual(alone);
    });
  });
}
