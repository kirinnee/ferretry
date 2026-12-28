/**
 * The built Pack page in a real browser, fake data: nothing sticks out sideways at 390 and 1280, no card's lines run out of its
 * box, no text on a card is under 12 px at the size the tree opens with, and the pictures are taken (the folded tree, a branch
 * open, 20 helpers, a phone, dark). A unit test has no boxes to measure (jsdom gives every box zero size); only a real browser does.
 *
 * One page per row: Chrome starts once, and each case only changes the width, the colour scheme and the address. NOT covered
 * here: touch gestures (the canvas has its own tests), and how fast the tree moves.
 */
import { describe, expect, it } from 'bun:test';
import { visualScene } from '@ferretry/app/testing/browser';
import type { Page } from 'playwright-core';

const scene = visualScene({ entry: 'fixtures/pack-page-scene.tsx', from: import.meta.dir, shots: 'PACKPAGE' });

const ready = async (page: Page): Promise<void> => {
  await page.waitForSelector('[data-pack-canvas]', { timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);
};

/** What a person would call cut: the page runs sideways, a card's own lines leave its box, or a card's text is under 12 px. */
const trouble = (page: Page) =>
  page.evaluate(() => {
    const sideways = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    const name = (el: Element): string => el.getAttribute('data-pack-card') ?? el.className.toString();
    const cards = [...document.querySelectorAll<HTMLElement>('.fy-tc')];
    const outOfBox = cards
      .filter(card => {
        const box = card.getBoundingClientRect();
        return [...card.querySelectorAll<HTMLElement>('.fy-tc-l1, .fy-tc-l2, .fy-tc-l3, .fy-tc-l4')].some(line => {
          const at = line.getBoundingClientRect();
          return at.bottom > box.bottom - 2 || at.right > box.right + 1;
        });
      })
      .map(name);
    const small = cards
      .flatMap(card => [...card.querySelectorAll<HTMLElement>('*')])
      .filter(
        el =>
          [...el.childNodes].some(n => n.nodeType === 3 && (n.textContent ?? '').trim() !== '') &&
          Number.parseFloat(getComputedStyle(el).fontSize) < 12,
      )
      .map(el => `${name(el.closest('.fy-tc') ?? el)} ${getComputedStyle(el).fontSize}`);
    return { sideways, outOfBox, small, cards: cards.length };
  });

type Shot = { name: string; width: number; query: string; scheme: 'light' | 'dark'; push?: number; touch?: boolean };
const SHOTS: readonly Shot[] = [
  { name: 'few-1280-light', width: 1280, query: 'n=4&deep=1', scheme: 'light' },
  { name: 'few-1280-light-open', width: 1280, query: 'n=4&deep=1', scheme: 'light', push: 2 },
  { name: 'seven-1280-dark', width: 1280, query: 'n=7&deep=1&mode=dark', scheme: 'dark' },
  { name: 'twenty-1280-light', width: 1280, query: 'n=20', scheme: 'light' },
  { name: 'studio-1280-light', width: 1280, query: 'n=7&deep=1&style=studio&palette=studio', scheme: 'light' },
  { name: 'phone-390-light', width: 390, query: 'n=4&deep=1', scheme: 'light', touch: true },
  { name: 'phone-390-light-push', width: 390, query: 'n=4&deep=1', scheme: 'light', push: 1, touch: true },
  { name: 'phone-390-dark', width: 390, query: 'n=4&deep=1&mode=dark', scheme: 'dark', touch: true },
  { name: 'long-names-390-light', width: 390, query: 'n=4&deep=1&long=1', scheme: 'light', touch: true },
  { name: 'long-names-1280-light', width: 1280, query: 'n=4&deep=1&long=1', scheme: 'light' },
];

/** A phone is a TOUCH screen: every link gets 44 px of height there, which once pushed line four off every card. */
const TOUCH = { hasTouch: true, isMobile: true, deviceScaleFactor: 2 } as const;

describe('the Pack page, built', () => {
  // The two cases each open their own context and page (`scene.open`) and read nothing the other writes, so their waits run beside each other.
  // Each shot sets its own width, colour scheme and address, so the shots of one kind of screen are dealt into PARTS rows, each on its own page.
  const PARTS = 3;
  for (const touch of [false, true])
    for (let part = 0; part < PARTS; part += 1) {
      const mine = SHOTS.filter(one => (one.touch === true) === touch).filter((_, at) => at % PARTS === part);
      if (mine.length === 0) continue;
      it.concurrent(
        `draws the tree with nothing cut, at every width and look, and takes the pictures (${touch ? 'touch' : 'mouse'}, part ${part + 1})`,
        () =>
          scene.open(
            { width: touch ? 390 : 1280, scheme: 'light' },
            async (page, run) => {
              for (const shot of mine) {
                await page.setViewportSize({ width: shot.width, height: touch ? 844 : 900 });
                await page.emulateMedia({ colorScheme: shot.scheme });
                await run.goto(`/?${shot.query}`);
                await ready(page);
                const folds = page.locator('[data-pack-fold]', { hasText: '+' });
                for (let i = 0; i < Math.min(shot.push ?? 0, await folds.count()); i += 1) {
                  await folds.nth(i).click();
                  await page.waitForTimeout(500);
                }
                await run.shot(page, shot.name, { fullPage: true });
                const seen = await trouble(page);
                expect({ shot: shot.name, ...seen, cards: seen.cards > 0 }).toEqual({
                  shot: shot.name,
                  sideways: 0,
                  outOfBox: [],
                  small: [],
                  cards: true,
                });
                // Line four (turns · tokens · context) is on every card that has figures, on a touch screen too.
                expect(await page.locator('.fy-tc-l4:visible').count()).toBeGreaterThan(0);
              }
              expect(run.errors).toEqual([]);
            },
            touch ? { context: TOUCH } : undefined,
          ),
        120_000,
      );
    }
});
