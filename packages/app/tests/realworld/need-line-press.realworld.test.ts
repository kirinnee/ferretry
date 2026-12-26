/**
 * J15, rule of josey (26 Dec 2026): A PRESS ANYWHERE ON A NEEDS-YOU LINE MAY ONLY OPEN SOMETHING. On a phone (390 px) a line with one
 * button that opens is a whole row; a line whose button ACTS ("Try again", `data-need-acts`), an install "Got it"
 * (`data-install-dismiss`) and a line with two actions keep their buttons with their words, and a press on their words does
 * nothing. Real browser, the real `NeedLine` and stylesheet (`fixtures/need-line-scene.tsx`), Paint dark.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);

const sceneHost = visualScene({
  entry: new URL('../integration/fixtures/need-line-scene.tsx', import.meta.url).pathname,
  shots: 'LOOK_PAGES',
});

describe('a press on a Needs-you line (J15)', () => {
  it('only a line that opens is a whole row; a line that acts keeps its button and its words', () =>
    sceneHost.open({ width: 390, scheme: 'dark' }, async (page, run) => {
      await run.goto('/?theme=watercolour-dark&style=paint');
      await page.waitForSelector('.fy-need', { timeout: 60_000 });
      await settled(page, { within: 30_000 });
      const read = await page.evaluate(() =>
        [...document.querySelectorAll('.fy-need')].map(row => {
          const button = row.querySelector('.fy-need__act > *') as HTMLElement;
          const words = (row.querySelector('.fy-need__words') as HTMLElement).getBoundingClientRect();
          const box = button.getBoundingClientRect();
          return {
            title: (row.querySelector('.fy-need__title')?.textContent ?? '').slice(0, 24),
            whole: row.hasAttribute('data-whole-row'),
            buttonWidth: Math.round(box.width),
            buttonFont: getComputedStyle(button).fontSize,
            wordsX: Math.round(words.left + 10),
            wordsY: Math.round(words.top + 6),
          };
        }),
      );
      for (const row of read) process.stdout.write(`J15b ${JSON.stringify(row)}\n`);
      await run.shot(page, '390-need-lines');
      expect(read.map(row => row.whole)).toEqual([true, false, false, false]);
      expect(read[0]?.buttonWidth, 'the opening line draws no button').toBeLessThanOrEqual(24);
      for (const row of read.slice(1)) {
        expect(row.buttonWidth, `"${row.title}" keeps its button`).toBeGreaterThan(40);
        expect(row.buttonFont, `"${row.title}" keeps its word`).not.toBe('0px');
      }
      const pressed = () => page.evaluate(() => (window as unknown as { __pressed?: string }).__pressed ?? null);
      // A press on the words of the lines that act does nothing; on the words of the line that opens it opens.
      for (const at of [read[1], read[2], read[3]]) await page.mouse.click(at?.wordsX ?? 0, at?.wordsY ?? 0);
      expect(await pressed(), 'a press on the words of a line that acts does nothing').toBeNull();
      await page.mouse.click(read[0]?.wordsX ?? 0, read[0]?.wordsY ?? 0);
      expect(await pressed(), 'a press on the words of a line that opens opens it').toBe('open');
      await page.locator('[data-need-acts]').click();
      expect(await pressed(), 'its own button still acts').toBe('retry');
      expect(run.errors).toEqual([]);
    }));
});
