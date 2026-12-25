import { describe, expect, it } from 'bun:test';
import { cells, settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/loop-now-scene.tsx', from: import.meta.dir, shots: 'LOOP_NOW' });
const MATRIX = [
  { width: 390, scheme: 'light' },
  { width: 1280, scheme: 'light' },
  { width: 390, scheme: 'dark' },
  { width: 1280, scheme: 'dark' },
] as const;

describe('the line now of a card', () => {
  for (const cell of cells(MATRIX)) {
    it(`draws on a row of its own, whole (${cell.width}, ${cell.scheme})`, () =>
      scene.open(cell, async (page, run) => {
        await run.goto(`/?theme=studio-${cell.scheme}`);
        await page.waitForSelector('.fy-board-card__now');
        await settled(page);
        const words = await page.locator('.fy-board-card__now').allInnerTexts();
        expect(words).toEqual(['Round 1. Theo builds', 'Round 2 of 6. Nova reviews', 'The loop stopped']);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        // never cut away: each line is as wide as its words need (no clipping)
        const clipped = await page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>('.fy-board-card__now')].filter(n => n.scrollWidth > n.clientWidth + 1).length,
        );
        expect(clipped).toBe(0);
        await run.shot(page, `${cell.width}-${cell.scheme}`, { fullPage: true });
        expect(run.errors).toEqual([]);
      }));
  }
});
