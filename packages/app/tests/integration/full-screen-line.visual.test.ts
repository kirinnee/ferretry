/**
 * FULL SCREEN, what only a real scroller shows (390, light): the same line of the text stands on top going in and out, even where the browser keeps
 * no scroll anchor (Safari: `overflow-anchor: none`); gone in at the beginning and nothing read on, the page stands as it was. What an answer given in full screen leaves behind: `full-screen-answer.visual.test.ts`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);

const scene = visualScene({
  entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'MENU_LIST',
});

describe('the text in full screen over a real scroller', () => {
  it('the same line stands on top going into full screen and out of it, with no scroll anchor in the browser', async () => {
    await scene.open({ width: 390, height: 844, mode: 'light' }, async (page, run) => {
      await run.goto('/d/ws/agenda/zoe/A1?asks=1&cards=cards-design&theme=studio-light');
      await page.waitForSelector('.fy-ask-head');
      await settled(page, { within: 30_000 });
      await page.locator('.fy-item .kt-page-tabs__list').getByRole('tab', { name: 'Design', exact: true }).click();
      // The text stands as plain letters until the worker that reads it has answered, and is then replaced: a line marked in the letters is gone.
      await page.waitForFunction(
        () =>
          document.querySelector('.fy-item__panel .dh-doc') !== null &&
          document.querySelector('.fy-item__panel [data-fy-hm-pending]') === null,
        undefined,
        { timeout: 30_000 },
      );
      // Gone in from the top of the item and nothing read on: out again the page stands as it did, its row of tabs in sight; by Escape with the browser's
      // own scroll anchor, by the button without one.
      const stands = () =>
        page.evaluate(() => {
          const sheet = document.querySelector<HTMLElement>('.fy-ask-sheet');
          const tabs = document.querySelector('.fy-item .kt-page-tabs__list');
          return { down: Math.round(sheet?.scrollTop ?? -1), tabs: Math.round(tabs?.getBoundingClientRect().top ?? -1) };
        });
      for (const [anchor, out] of [
        ['auto', 'Escape'],
        ['none', 'button'],
      ] as const) {
          await page.evaluate(each => {
            const sheet = document.querySelector<HTMLElement>('.fy-ask-sheet');
            if (sheet === null) throw new Error('no sheet');
            sheet.style.overflowAnchor = each;
            sheet.style.scrollBehavior = 'auto';
            sheet.scrollTop = 0;
          }, anchor);
          const before = await stands();
          expect(before, 'the item at its top').toMatchObject({ down: 0 });
          await page.locator('[data-item-full]').dispatchEvent('click');
          await page.waitForSelector('[data-reading-full]');
          await page.waitForTimeout(100);
          expect((await stands()).down, 'nothing is above the text in full screen').toBe(0);
          await (out === 'button'
            ? page.locator('[data-item-full]').dispatchEvent('click')
            : page.keyboard.press('Escape'));
          await page.waitForSelector('[data-reading-full]', { state: 'detached' });
          await page.waitForTimeout(250);
          expect(await stands(), `out by ${out}, scroll anchor ${anchor}`).toEqual(before);
        }
      // The page without a scroll anchor, as Safari is; the sheet scrolled so that the button stands at its top (in the row of tabs, or over the text).
      await page.evaluate(() => {
        const sheet = document.querySelector<HTMLElement>('.fy-ask-sheet');
        const panel = document.querySelector<HTMLElement>('[data-item-full-bar]');
        if (sheet === null || panel === null) throw new Error('no sheet');
        sheet.style.overflowAnchor = 'none';
        sheet.style.scrollBehavior = 'auto';
        sheet.scrollTop += panel.getBoundingClientRect().top - sheet.getBoundingClientRect().top;
      });
      // The block on top of the text (the first one still in sight under the bar) gets a tag; where it stands is read by the tag.
      const mark = () =>
        page.evaluate(() => {
          for (const old of document.querySelectorAll('[data-test-line]')) old.removeAttribute('data-test-line');
          const top = document.querySelector<HTMLElement>('.fy-ask-sheet')?.getBoundingClientRect().top ?? 0;
          const found = [
            ...document.querySelectorAll<HTMLElement>(
              '.fy-item__panel :is(h1, h2, h3, h4, h5, h6, p, li, pre, blockquote, table, img)',
            ),
          ].find(each => each.getBoundingClientRect().bottom > top + 48);
          found?.setAttribute('data-test-line', '');
          return {
            text: found?.textContent?.slice(0, 40) ?? '',
            at: Math.round((found?.getBoundingClientRect().top ?? 0) - top),
          };
        });
      const where = () =>
        page.evaluate(() => {
          const top = document.querySelector<HTMLElement>('.fy-ask-sheet')?.getBoundingClientRect().top ?? 0;
          const found = document.querySelector('[data-test-line]');
          return Math.round((found?.getBoundingClientRect().top ?? 9999) - top);
        });
      const one = await mark();
      expect(one.text.length, 'a line was found').toBeGreaterThan(0);
      await page.locator('[data-item-full]').click();
      await page.waitForSelector('[data-reading-full]');
      await settled(page, { within: 30_000 });
      const inside = await where();
      expect(
        Math.abs(inside - one.at),
        `going in: the line stands where it stood (${String(one.at)} -> ${String(inside)})`,
      ).toBeLessThanOrEqual(8);
      // Far into the text, then Back: the line that stood on top is still on top.
      await page.evaluate(() => {
        const sheet = document.querySelector<HTMLElement>('.fy-ask-sheet');
        if (sheet !== null) sheet.scrollTop += 1500;
      });
      await page.waitForTimeout(200);
      const deep = await mark();
      // Back stays in reach by a press, far into the text (the bar is the sheet's top): the point under its middle is the button.
      const reach = await page.evaluate(() => {
        const button = document.querySelector('[data-item-full]');
        if (button === null) return { top: -1, pressable: false };
        const box = button.getBoundingClientRect();
        const at = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return { top: Math.round(box.top), pressable: at !== null && button.contains(at) };
      });
      expect(reach.pressable, `Back takes a press far down the text (it stands at ${String(reach.top)})`).toBe(true);
      // Pressed in place: the test must not scroll the sheet to find the button.
      await page.locator('[data-item-full]').dispatchEvent('click');
      await page.waitForSelector('[data-reading-full]', { state: 'detached' });
      await settled(page, { within: 30_000 });
      const out = await where();
      expect(
        Math.abs(out - deep.at),
        `coming out: the line stands where it stood (${String(deep.at)} -> ${String(out)})`,
      ).toBeLessThanOrEqual(8);
      // Gone in from the middle and scrolled up to the beginning inside: the beginning is what was read last, so its line stays.
      await page.locator('[data-item-full]').dispatchEvent('click');
      await page.waitForSelector('[data-reading-full]');
      await page.waitForTimeout(100);
      await page.evaluate(() => {
        const sheet = document.querySelector<HTMLElement>('.fy-ask-sheet');
        sheet?.dispatchEvent(new WheelEvent('wheel'));
        if (sheet !== null) sheet.scrollTop = 0;
      });
      await page.waitForTimeout(50);
      const first = await mark();
      await page.keyboard.press('Escape');
      await page.waitForSelector('[data-reading-full]', { state: 'detached' });
      await page.waitForTimeout(250);
      const last = await where();
      expect(
        Math.abs(last - first.at),
        `up to the beginning inside: its line stands where it stood (${String(first.at)} -> ${String(last)})`,
      ).toBeLessThanOrEqual(8);
    });
  });
});
