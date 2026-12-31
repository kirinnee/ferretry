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
      await page.evaluate(() => {
        const sheet = document.querySelector<HTMLElement>('.fy-ask-sheet');
        if (sheet === null) throw new Error('no sheet');
        sheet.style.overflowAnchor = 'none';
        const heading = document.querySelectorAll<HTMLElement>('.fy-item__panel h2')[6];
        if (heading === undefined) throw new Error('no heading to scroll to');
        const box = sheet.getBoundingClientRect();
        sheet.scrollTop += heading.getBoundingClientRect().top - box.top - 120;
      });
      // The line that stands near the top of the sheet, and how far below its top it stands.
      const mark = () =>
        page.evaluate(() => {
          const sheet = document.querySelector<HTMLElement>('.fy-ask-sheet');
          const top = sheet?.getBoundingClientRect().top ?? 0;
          const found = [...document.querySelectorAll<HTMLElement>('.fy-item__panel h2')].find(
            each => each.getBoundingClientRect().top - top > 60,
          );
          return { text: found?.textContent ?? '', at: Math.round((found?.getBoundingClientRect().top ?? 0) - top) };
        });
      const before = await mark();
      const scroll = () =>
        page.evaluate(() => {
          const sheet = document.querySelector<HTMLElement>('.fy-ask-sheet');
          return `top ${String(Math.round(sheet?.scrollTop ?? -1))} of ${String(sheet?.scrollHeight ?? -1)} in ${String(sheet?.clientHeight ?? -1)}`;
        });
      const scrollBefore = await scroll();
      await page.evaluate(() => {
        const sheet = document.querySelector<HTMLElement>('.fy-ask-sheet');
        const log: string[] = [];
        (window as unknown as { __log: string[] }).__log = log;
        sheet?.addEventListener('scroll', () => log.push(`scroll to ${String(Math.round(sheet.scrollTop))}`));
        if (sheet !== null) {
          const proto = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
          if (proto?.set !== undefined && proto.get !== undefined) {
            const { get, set } = proto;
            Object.defineProperty(sheet, 'scrollTop', {
              configurable: true,
              get() {
                return get.call(this);
              },
              set(value: number) {
                log.push(`set ${String(Math.round(value))} by ${(new Error().stack ?? '').split('\n').slice(2, 5).map(line => line.trim().replace(/https?:\/\/[^/]+\//u, '')).join(' < ')}`);
                set.call(this, value);
              },
            });
          }
        }
      });
      await page.locator('[data-item-full]').click();
      await page.waitForSelector('[data-reading-full]');
      await settled(page, { within: 30_000 });
      console.log('SCROLLLOG', JSON.stringify(await page.evaluate(() => (window as unknown as { __log: string[] }).__log)));
      const inside = await page.evaluate(() => {
        const sheet = document.querySelector<HTMLElement>('.fy-ask-sheet');
        const top = sheet?.getBoundingClientRect().top ?? 0;
        const name = (document.querySelectorAll<HTMLElement>('.fy-item__panel h2')[6]?.textContent ?? '');
        const heading = [...document.querySelectorAll<HTMLElement>('.fy-item__panel h2')].find(each => each.textContent === name);
        return { text: name, at: Math.round((heading?.getBoundingClientRect().top ?? 0) - top) };
      });
      expect(before.text.length, 'a line was found on top').toBeGreaterThan(0);
      const sameLine = await page.evaluate(
        (text: string) => {
          const sheet = document.querySelector<HTMLElement>('.fy-ask-sheet');
          const top = sheet?.getBoundingClientRect().top ?? 0;
          const heading = [...document.querySelectorAll<HTMLElement>('.fy-item__panel h2')].find(each => each.textContent === text);
          return Math.round((heading?.getBoundingClientRect().top ?? 9999) - top);
        },
        before.text,
      );
      expect(Math.abs(sameLine - before.at), `going in: "${before.text}" stays where it was (${String(before.at)} -> ${String(sameLine)}; heading 7 at ${String(inside.at)}; sheet ${scrollBefore} -> ${await scroll()})`).toBeLessThanOrEqual(8);
      await page.locator('[data-item-full]').click();
      await page.waitForSelector('[data-reading-full]', { state: 'detached' });
      await settled(page, { within: 30_000 });
      const out = await page.evaluate(
        (text: string) => {
          const sheet = document.querySelector<HTMLElement>('.fy-ask-sheet');
          const top = sheet?.getBoundingClientRect().top ?? 0;
          const heading = [...document.querySelectorAll<HTMLElement>('.fy-item__panel h2')].find(each => each.textContent === text);
          return Math.round((heading?.getBoundingClientRect().top ?? 9999) - top);
        },
        before.text,
      );
      expect(Math.abs(out - before.at), `coming out: the same line stands where it was (${String(before.at)} -> ${String(out)})`).toBeLessThanOrEqual(8);
    });
  });
});
