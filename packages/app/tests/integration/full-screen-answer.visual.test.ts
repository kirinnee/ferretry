/**
 * FULL SCREEN, the two things only a real router and a real scroller show (390, light): an answer given IN full screen leaves no history step
 * behind (the item over its chat is gone, the chat stands: ONE way out), and the same line of the text stands on top going in and out, even where the
 * browser keeps no scroll anchor (Safari: \`overflow-anchor: none\`).
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);

const scene = visualScene({
  entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'MENU_LIST',
});

const OVER_CHAT = '/d/ws/agenda/zoe/A1?asks=1&cards=cards-design&from=chat&chat=zoe&theme=studio-light';

describe('full screen over the real router', () => {
  it('an answer given in full screen leaves the item and no step behind: the chat stands, and Back from it is not the item again', async () => {
    await scene.open({ width: 390, height: 844, mode: 'light' }, async (page, run) => {
      await run.goto(OVER_CHAT);
      await page.waitForSelector('.fy-ask-head');
      await settled(page, { within: 30_000 });
      const steps = await page.evaluate(() => window.history.length);
      await page.locator('.fy-item .kt-page-tabs__list').getByRole('tab', { name: 'Design', exact: true }).click();
      await page.locator('[data-item-full]').click();
      await page.waitForSelector('[data-reading-full]');
      expect(await page.evaluate(() => window.history.length), 'full screen adds ONE step').toBe(steps + 1);
      await page.getByRole('button', { name: /^Approve/u }).click();
      await page.waitForSelector('.fy-ask-head', { state: 'detached', timeout: 30_000 });
      await settled(page, { within: 30_000 });
      expect(new URL(page.url()).pathname, 'the chat of the ferret').toBe('/d/ws/ferrets/zoe/chat');
      expect(await page.locator('.fy-item').count(), 'no item stands over it').toBe(0);
    });
  });

  it('the same line stands on top going into full screen and out of it, with no scroll anchor in the browser', async () => {
    await scene.open({ width: 390, height: 844, mode: 'light' }, async (page, run) => {
      await run.goto('/d/ws/agenda/zoe/A1?asks=1&cards=cards-design&theme=studio-light');
      await page.waitForSelector('.fy-ask-head');
      await settled(page, { within: 30_000 });
      await page.locator('.fy-item .kt-page-tabs__list').getByRole('tab', { name: 'Design', exact: true }).click();
      // The page without a scroll anchor, as Safari is; the sheet scrolled so that the text's own bar (the button) stands at its top.
      await page.evaluate(() => {
        const sheet = document.querySelector<HTMLElement>('.fy-ask-sheet');
        const panel = document.querySelector<HTMLElement>('.fy-item__panel');
        if (sheet === null || panel === null) throw new Error('no sheet');
        sheet.style.overflowAnchor = 'none';
        sheet.scrollTop += panel.getBoundingClientRect().top - sheet.getBoundingClientRect().top;
      });
      // The block on top of the text (the first one still in sight under the bar) gets a tag; where it stands is read by the tag.
      const mark = () =>
        page.evaluate(() => {
          for (const old of document.querySelectorAll('[data-test-line]')) old.removeAttribute('data-test-line');
          const top = document.querySelector<HTMLElement>('.fy-ask-sheet')?.getBoundingClientRect().top ?? 0;
          const found = [...document.querySelectorAll<HTMLElement>('.fy-item__panel :is(h1, h2, h3, h4, h5, h6, p, li, pre, blockquote, table, img)')].find(
            each => each.getBoundingClientRect().bottom > top + 48,
          );
          found?.setAttribute('data-test-line', '');
          return { text: found?.textContent?.slice(0, 40) ?? '', at: Math.round((found?.getBoundingClientRect().top ?? 0) - top) };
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
      expect(Math.abs(inside - one.at), `going in: the line stands where it stood (${String(one.at)} -> ${String(inside)})`).toBeLessThanOrEqual(8);
      // Far into the text, then Back: the line that stood on top is still on top.
      await page.evaluate(() => {
        const sheet = document.querySelector<HTMLElement>('.fy-ask-sheet');
        if (sheet !== null) sheet.scrollTop += 1500;
      });
      await page.waitForTimeout(200);
      const deep = await mark();
      await page.evaluate(() => {
        const rows: string[] = [];
        (window as unknown as { __rows: string[] }).__rows = rows;
        const t0 = performance.now();
        const tick = () => {
          const sheet = document.querySelector<HTMLElement>('.fy-ask-sheet');
          const top = sheet?.getBoundingClientRect().top ?? 0;
          const line = document.querySelector('[data-test-line]');
          rows.push(`${String(Math.round(performance.now() - t0))}ms line ${String(Math.round((line?.getBoundingClientRect().top ?? 9999) - top))} st ${String(Math.round(sheet?.scrollTop ?? -1))} sh ${String(sheet?.scrollHeight ?? -1)}`);
          if (performance.now() - t0 < 900) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      await page.locator('[data-item-full]').click();
      await page.waitForSelector('[data-reading-full]', { state: 'detached' });
      await settled(page, { within: 30_000 });
      await page.waitForTimeout(500);
      console.log('ROWS', JSON.stringify(await page.evaluate(() => (window as unknown as { __rows: string[] }).__rows.filter((_, at) => at % 6 === 0))));
      const out = await where();
      expect(Math.abs(out - deep.at), `coming out: the line stands where it stood (${String(deep.at)} -> ${String(out)})`).toBeLessThanOrEqual(8);
    });
  });
});
