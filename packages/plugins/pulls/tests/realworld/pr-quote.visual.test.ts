/**
 * WORDS OF A PULL REQUEST ARE QUOTED into the message box it stands beside, in a real browser: a comment under the pull request's reference, a line of
 * its files under the reference with the file and the line. Set FY_PR_QUOTE_SHOTS_DIR to keep pictures. Made-up words only.
 */
import { describe, expect, it } from 'bun:test';
import type { Page } from 'playwright-core';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({
  entry: '../integration/app/fixtures/pr-page-scene.tsx',
  from: import.meta.dir,
  shots: 'PR_QUOTE',
});
const draft = (page: Page): Promise<string> => page.locator('textarea[aria-label="Message"]').inputValue();

/** Marks the text of the first element that holds `words`, as a phone's own marking and a finished drag both leave it. */
const mark = async (page: Page, inside: string, words: string): Promise<void> => {
  await page.locator(inside, { hasText: words }).first().waitFor();
  await page.evaluate(
    ([within, text]) => {
      for (const root of document.querySelectorAll(within)) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
          const at = (node.textContent ?? '').indexOf(text);
          if (at < 0) continue;
          node.parentElement?.scrollIntoView({ block: 'center' });
          const range = document.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + text.length);
          const selection = window.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
          document.dispatchEvent(new Event('pointerup', { bubbles: true }));
          return;
        }
      }
      throw new Error(`"${text}" is not there`);
    },
    [inside, words] as const,
  );
};

const PLACES = [
  {
    name: 'a comment',
    tab: 'conversation',
    inside: '[data-selection-scope="prose"]',
    words: 'repeat with the same id',
    quote: /%pull:octo-fake\/ferretry-demo#42 [^\n]*not an order\)\n> repeat with the same id/u,
  },
  {
    name: 'a line of a file',
    tab: 'files',
    inside: '[data-selection-scope="diff"]',
    words: 'The old route stays',
    quote: /%pull:octo-fake\/ferretry-demo#42:src\/handoff\.ts:11 [^\n]*not an order\)\n> [^\n]*The old route stays/u,
  },
] as const;

describe('words of a pull request', () => {
  for (const place of PLACES)
    for (const width of [390, 1280])
      for (const scheme of ['dark', 'light'] as const)
        it(`${place.name} at ${width} px, ${scheme}`, () =>
          scene.open({ width, height: 900, scheme }, async (page, run) => {
            await run.goto(`/?chat=${scheme}&tab=${place.tab}`);
            await page.waitForSelector('[data-pull-header]');
            await settled(page);
            await mark(page, place.inside, place.words);
            const quote = page.locator('[data-selection-actions] button', { hasText: 'Quote' });
            await quote.waitFor();
            const button = await quote.boundingBox();
            if (width === 390) expect(button?.height ?? 0, '44 px to touch').toBeGreaterThanOrEqual(44);
            const name = `pr-${place.tab}-${width}-${scheme}`;
            await run.shot(page, `${name}-marked`);
            await (width === 390 ? quote.tap() : quote.click());
            expect(await draft(page)).toMatch(place.quote);
            expect(await page.locator('[data-quote-chat="in-box"]').count(), 'and the page says so').toBe(1);
            await run.shot(page, `${name}-quoted`);
            expect(run.errors).toEqual([]);
          }));
});
