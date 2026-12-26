/**
 * J15 with J21 (UI pass, 26 Dec 2026): HOME ON A PHONE. A line of "Needs you" with ONE action opens as a whole row: no button is drawn
 * in it, the words may take two lines at most, the press area is the whole row (a real press on the words opens the item) and the one
 * button stays the real focus stop. The bar says only the computer's name. Real browser over the real app
 * (`fixtures/mobile-scene.tsx`), Paint dark, 390 x 844; px are printed as `J15 ...`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);

const sceneHost = visualScene({
  entry: new URL('../integration/fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'LOOK_PAGES',
});

describe('Home on a phone (J15, J21)', () => {
  it('a one-action line is a whole row of at most two lines with no button in it; the bar says the computer name only', () =>
    sceneHost.open({ width: 390, scheme: 'dark' }, async (page, run) => {
      await run.goto('/d/ws?theme=watercolour-dark&style=paint');
      await page.waitForSelector('[data-slot="phone-title"]', { timeout: 60_000 });
      await page.waitForSelector('.fy-need', { timeout: 60_000 });
      await settled(page, { within: 30_000 });
      const read = await page.evaluate(() => {
        const bar = document.querySelector('.fy-phone-title__text')?.firstChild?.textContent?.trim() ?? '';
        const h1 = document.querySelector('.fy-home__head h1');
        const lineHeight = (node: Element) => Number.parseFloat(getComputedStyle(node).lineHeight);
        const rows = [...document.querySelectorAll('.fy-need')]
          .filter(row => !(row as HTMLElement).hidden)
          .map(row => {
            const act = row.querySelector('.fy-need__act') as HTMLElement;
            const buttons = [...act.children];
            const words = (row.querySelector('.fy-need__words') ??
              row.querySelector('.fy-need__title')?.parentElement) as HTMLElement;
            const box = row.getBoundingClientRect();
            const button = buttons[0] as HTMLElement | undefined;
            // A button that ACTS ("Try again", `data-need-acts`) keeps its button: only a line whose one button OPENS is a whole row.
            const opens =
              buttons.length === 1 &&
              button?.closest('[data-need-acts]') === null &&
              !button?.hasAttribute('data-need-acts');
            const buttonStyle = button === undefined ? undefined : getComputedStyle(button);
            const pressed = button === undefined ? undefined : button.getBoundingClientRect();
            return {
              actions: buttons.length,
              opens,
              rowHeight: Math.round(box.height),
              wordsHeight: Math.round(words.getBoundingClientRect().height),
              wordsLines: Math.round(
                words.getBoundingClientRect().height / lineHeight(words.querySelector('.fy-need__title') ?? words),
              ),
              buttonWidth: Math.round(pressed?.width ?? 0),
              buttonBorder: buttonStyle?.borderTopWidth,
              buttonBackground: buttonStyle?.backgroundColor,
              afterPosition: button === undefined ? '' : getComputedStyle(button, '::after').position,
              title: (row.querySelector('.fy-need__title')?.textContent ?? '').slice(0, 40),
              wordsLeft: Math.round(words.getBoundingClientRect().left),
              wordsTop: Math.round(words.getBoundingClientRect().top),
            };
          });
        return {
          bar,
          h1: h1 === null ? null : { text: h1.textContent, width: h1.getBoundingClientRect().width },
          rows,
        };
      });
      process.stdout.write(`J15 bar=${JSON.stringify(read.bar)} h1=${JSON.stringify(read.h1)}\n`);
      for (const row of read.rows) process.stdout.write(`J15 row ${JSON.stringify(row)}\n`);
      await run.shot(page, '390-home');
      expect(read.rows.length, 'Home shows lines that need the person').toBeGreaterThan(0);
      // The bar says only the computer's name: the same words as the page's own heading, which is then for screen readers only.
      expect(read.bar).not.toBe('Home');
      expect(read.h1?.text).toBe(read.bar);
      expect(read.h1?.width, 'the heading under the bar is screen readers only').toBeLessThanOrEqual(1);
      const single = read.rows.filter(row => row.actions === 1 && row.opens);
      expect(single.length, 'there is a line whose one button opens, to look at').toBeGreaterThan(0);
      for (const row of single) {
        expect(
          row.buttonWidth,
          `"${row.title}": no button is drawn in the row (its arrow is at most 24 px wide)`,
        ).toBeLessThanOrEqual(24);
        expect(row.wordsLines, `"${row.title}": its words take at most two lines`).toBeLessThanOrEqual(2);
        expect(row.rowHeight, `"${row.title}": the row is 44 px at least`).toBeGreaterThanOrEqual(44);
        expect(row.afterPosition, `"${row.title}": the press area is the whole row`).toBe('absolute');
      }
      // A real press on the words (not on the arrow) opens the item: the address changes.
      const first = single[0];
      const before = page.url();
      await page.mouse.click((first?.wordsLeft ?? 0) + 10, (first?.wordsTop ?? 0) + 6);
      await page.waitForFunction(from => window.location.href !== from, before, { timeout: 10_000 });
      expect(run.errors).toEqual([]);
    }));
});
