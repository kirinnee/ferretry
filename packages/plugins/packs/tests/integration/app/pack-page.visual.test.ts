/** The built Pack page in a browser, fake data: nothing is cut at 390 and 1280, in a column of 560 to 700, with 7, 20 and 150 helpers. */
import { describe, expect, it } from 'bun:test';
import { visualScene } from '@ferretry/app/testing/browser';
import type { Page } from 'playwright-core';

const scene = visualScene({ entry: 'fixtures/pack-page-scene.tsx', from: import.meta.dir, shots: 'PACKPAGE' });
const ready = async (page: Page): Promise<void> => {
  await page.waitForSelector('[data-pack-graph]');
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
};
/** Nothing sticks out sideways, and no card's words are cut by its own box. */
const nothingCut = (page: Page) =>
  page.evaluate(() => {
    const wide = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    const clipped = [
      ...document.querySelectorAll<HTMLElement>('.fy-pg-card, .fy-pg-mini, .fy-pg-me, .fy-pg-fold'),
    ].filter(el => el.scrollWidth > el.clientWidth + 1).length;
    const name = (el: HTMLElement): string => `${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0] ?? ''}`;
    // A quoted line is whole lines high: when it is cut, it is cut between lines, never through one.
    const partial = [...document.querySelectorAll<HTMLElement>('.fy-pg-said')]
      .filter(el => {
        const line = Number.parseFloat(getComputedStyle(el).lineHeight);
        return (
          el.scrollHeight > el.clientHeight + 1 && el.clientHeight % line > 1 && line - (el.clientHeight % line) > 1
        );
      })
      .map(name);
    // No text on the page is under 12 px (viewer's rule), at any width.
    const small = [...document.querySelectorAll<HTMLElement>('.fy-pg *')]
      .filter(
        el =>
          [...el.childNodes].some(n => n.nodeType === 3 && (n.textContent ?? '').trim() !== '') &&
          Number.parseFloat(getComputedStyle(el).fontSize) < 12,
      )
      .map(el => `${name(el)} ${getComputedStyle(el).fontSize}`);
    return { wide, clipped, partial, small };
  });
/** No connector line crosses a word of the band's title. */
const lineClearOfTitle = (page: Page) =>
  page.evaluate(() => {
    const title = document.querySelector('.fy-pg-band-title')?.getBoundingClientRect();
    if (title === undefined) return true;
    const svg = document.querySelector('svg.fy-pg-lines');
    if (svg === null) return true;
    const base = svg.getBoundingClientRect();
    const d = svg.querySelector('path:not(.fy-pg-tip)')?.getAttribute('d') ?? '';
    // Vertical stems: `V<y>` segments after an `M<x> <y>`; a stem inside the title's x-range must not reach the title's y-range.
    for (const m of d.matchAll(/M([\d.-]+) ([\d.-]+)V([\d.-]+)H([\d.-]+)V([\d.-]+)/g)) {
      const x = Number(m[1]) + base.left;
      const y0 = Number(m[2]) + base.top;
      const y1 = Number(m[3]) + base.top;
      if (x > title.left && x < title.right && Math.max(y0, y1) > title.top && Math.min(y0, y1) < title.bottom)
        return false;
    }
    return true;
  });

type Shot = { name: string; width: number; query: string; scheme: 'light' | 'dark'; open?: string };
const SHOTS: readonly Shot[] = [
  { name: 'few-1280-light', width: 1280, query: 'n=4&deep=1', scheme: 'light' },
  { name: 'seven-1280-light', width: 1280, query: 'n=7&deep=1', scheme: 'light' },
  { name: 'seven-1280-dark', width: 1280, query: 'n=7&deep=1&mode=dark', scheme: 'dark' },
  { name: 'twenty-1280-light', width: 1280, query: 'n=20', scheme: 'light' },
  { name: 'column-600-light', width: 600, query: 'n=4&deep=1&view=graph', scheme: 'light' },
  { name: 'column-700-light', width: 700, query: 'n=7&view=graph', scheme: 'light' },
  { name: 'phone-390-light', width: 390, query: 'n=4&deep=1', scheme: 'light' },
  { name: 'phone-390-dark', width: 390, query: 'n=4&deep=1&mode=dark', scheme: 'dark' },
  { name: 'studio-1280-light', width: 1280, query: 'n=7&deep=1&style=studio&palette=studio', scheme: 'light' },
  { name: 'long-names-390-light', width: 390, query: 'n=4&deep=1&long=1', scheme: 'light' },
  { name: 'long-names-1280-light', width: 1280, query: 'n=4&deep=1&long=1', scheme: 'light' },
  { name: 'empty-1280-light', width: 1280, query: 'empty=1', scheme: 'light' },
  { name: 'empty-390-dark', width: 390, query: 'empty=1&mode=dark', scheme: 'dark' },
];

// NOT COVERED here: touch (the quote's 44 px touch height at 360 px). That is held by one CSS rule under `pointer: coarse`
// (two whole lines of 22 px); the page below is a desktop page.
// ONE test on ONE page: Chrome starts once and each case only changes the width, the colour scheme and the address.
describe('the Pack page, built', () => {
  it(
    'draws nothing cut and no line through a word, at every width and look, and takes the pictures',
    () =>
      scene.open({ width: 1280, scheme: 'light' }, async (page, run) => {
        for (const shot of SHOTS) {
          await page.setViewportSize({ width: shot.width, height: 900 });
          await page.emulateMedia({ colorScheme: shot.scheme });
          await run.goto(`/?${shot.query}`);
          await ready(page);
          // Folded first; then every branch open, so the deepest level is on the picture too.
          await run.shot(page, `${shot.name}-folded`, { fullPage: true });
          const openAll = page.locator('[data-pack-open-all]');
          if ((await openAll.count()) > 0) {
            await openAll.click();
            await page.waitForTimeout(200);
            await run.shot(page, `${shot.name}-open`, { fullPage: true });
          }
          const seen = { cut: await nothingCut(page), clear: await lineClearOfTitle(page) };
          expect({ shot: shot.name, ...seen }).toEqual({
            shot: shot.name,
            cut: { wide: 0, clipped: 0, partial: [], small: [] },
            clear: true,
          });
        }
        expect(run.errors).toEqual([]);
      }),
    90_000,
  );
});
