/**
 * A FERRET'S MESSAGE HAS NO BUBBLE: it is written straight on the page, and only the person's own message has one. In a real browser,
 * with the home page's stylesheet loaded, because that is what once put a card round every message: two things had the same class name.
 */
import { describe, expect, it } from 'bun:test';
import type { Page } from 'playwright-core';
import { visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/message-box-scene.tsx', from: import.meta.dir });

/** What makes a box of an element: a ground, a border, a shadow, a padding. */
const boxOf = (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate(element => {
      const style = getComputedStyle(element);
      return {
        ground: style.backgroundColor === 'rgba(0, 0, 0, 0)' && style.backgroundImage === 'none' ? 'none' : 'some',
        border: Number.parseFloat(style.borderTopWidth) + Number.parseFloat(style.borderLeftWidth),
        shadow: style.boxShadow === 'none' ? 'none' : 'some',
        padding: Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingLeft),
      };
    });

const NO_BOX = { ground: 'none', border: 0, shadow: 'none', padding: 0 };

describe('the box round a message', () => {
  for (const width of [390, 1280])
    for (const look of [
      'style=paint&palette=studio',
      'style=studio&palette=aurora',
      'style=accessible&palette=contrast',
    ])
      it(`is the person's alone at ${width} px (${look})`, () =>
        scene.open({ width, scheme: 'light' }, async (page, run) => {
          await run.goto(`/?${look}&mode=light`);
          const written = '[data-transcript-kind]:not([data-transcript-kind="user"]) [data-fy-hypermedia]';
          await page.locator(`${written} li`).first().waitFor();
          expect(await boxOf(page, written)).toEqual(NO_BOX);
          const own = await boxOf(page, '[data-transcript-kind="user"]');
          expect(own.ground).toBe('some');
          expect(own.padding).toBeGreaterThan(10);
          const card = await boxOf(page, '.fy-home-card');
          expect(card.ground).toBe('some');
          expect(card.border).toBeGreaterThan(0);
          expect(card.padding).toBeGreaterThan(20);
          expect(run.errors).toEqual([]);
        }));
});
