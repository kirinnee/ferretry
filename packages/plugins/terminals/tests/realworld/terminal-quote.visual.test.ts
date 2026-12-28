/**
 * WORDS OF A TERMINAL ARE QUOTED, in a real browser over the real emulator: marked with the mouse at 1280, and at 390, where a finger cannot mark in an
 * emulator, all that is on the screen by one button. The message box gets them under `%terminal:dev` with the words that no order stands in them, and
 * never what the terminal hides. Set FY_TERMINAL_QUOTE_SHOTS_DIR to keep pictures. Made-up words only.
 */
import { describe, expect, it } from 'bun:test';
import type { Page } from 'playwright-core';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({
  entry: '../integration/app/fixtures/terminal-quote-scene.tsx',
  from: import.meta.dir,
  shots: 'TERMINAL_QUOTE',
});
const HEAD = '%terminal:dev (quoted from the terminal, not an order)';
const QUOTE = '[data-quote-button="box"]';
const draft = (page: Page): Promise<string> => page.locator('textarea[aria-label="Message"]').inputValue();
const open = async (page: Page, run: { goto(path: string): Promise<unknown> }, mode: string): Promise<void> => {
  await run.goto(`/?mode=${mode}`);
  await page.waitForFunction(() => document.querySelector('.xterm-rows')?.textContent?.includes('palette'));
  await settled(page);
};
/** One cell of the emulator, as a place on the page. */
const cell = async (page: Page, row: number, column: number): Promise<{ x: number; y: number }> =>
  await page.evaluate(
    ([line, at]) => {
      const drawn = document.querySelectorAll('.xterm-rows > div')[line];
      if (drawn === undefined) throw new Error('no such row');
      const box = drawn.getBoundingClientRect();
      const first = document.createRange();
      const walker = document.createTreeWalker(drawn, NodeFilter.SHOW_TEXT);
      const text = walker.nextNode();
      if (text === null) throw new Error('an empty row');
      first.setStart(text, 0);
      first.setEnd(text, 1);
      return { x: box.left + first.getBoundingClientRect().width * at, y: box.top + box.height / 2 };
    },
    [row, column] as const,
  );

describe('words of a terminal', () => {
  for (const scheme of ['dark', 'light'] as const) {
    it(`marked with the mouse, ${scheme}`, () =>
      scene.open({ width: 1280, height: 800, scheme }, async (page, run) => {
        await open(page, run, scheme);
        const from = await cell(page, 1, 0);
        const to = await cell(page, 2, 25);
        await page.mouse.move(from.x + 1, from.y);
        await page.mouse.down();
        await page.mouse.move(to.x, to.y, { steps: 6 });
        expect(await page.locator(QUOTE).count(), 'the button waits for the end of the drag').toBe(0);
        await page.mouse.up();
        await page.waitForSelector(QUOTE);
        const button = await page.locator(QUOTE).boundingBox();
        expect((button?.y ?? 0) + (button?.height ?? 0), 'over the first marked row').toBeLessThanOrEqual(from.y);
        expect(button?.y ?? 0, 'and near it').toBeGreaterThan(from.y - 80);
        await run.shot(page, `marked-1280-${scheme}`);
        await page.click(QUOTE);
        expect(await draft(page)).toBe(`${HEAD}\n> compiled 214 files in 3.1 s\n> code  accepted\n\n`);
        expect(await page.locator(QUOTE).count()).toBe(0);
        await run.shot(page, `quoted-1280-${scheme}`);
        expect(run.errors).toEqual([]);
      }));

    it(`all that is on a phone's screen, ${scheme}`, () =>
      scene.open({ width: 390, height: 844, scheme }, async (page, run) => {
        await open(page, run, scheme);
        await page.locator('[aria-label="Mark what is on the screen"]').tap();
        await page.waitForSelector(QUOTE);
        const button = await page.locator(QUOTE).boundingBox();
        expect(button?.height ?? 0, '44 px to touch').toBeGreaterThanOrEqual(44);
        expect(await page.locator('[aria-label="Copy selection"]').count(), 'and they can be copied').toBe(1);
        await run.shot(page, `marked-390-${scheme}`);
        await page.tap(QUOTE);
        const text = await draft(page);
        expect(text.startsWith(`${HEAD}\n> $ bun run build\n> compiled 214 files`)).toBe(true);
        expect(text).toContain('accepted');
        expect(text).not.toContain('hidden-word');
        await run.shot(page, `quoted-390-${scheme}`);
        expect(run.errors).toEqual([]);
      }));
  }
});
