/**
 * FULL SCREEN FOR A DESIGN, in a real browser over the REAL app (`fixtures/mobile-scene.tsx`): from the Design tab a button in the item's bar
 * hides the head, the cards and the tabs; what stays is one slim bar, the text, the answers in ONE row and the message box. Approve is
 * still pressable, what was typed in the message box stays, and Back (the bar's button, Escape, the phone's back) returns to the item.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);

const scene = visualScene({ entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname, shots: 'MENU_LIST' });

describe('full screen for a design', () => {
  it('shows only the bar, the text, the answers and the message box; Back returns to the item with the typed words', async () => {
    await scene.open({ width: 390, height: 844, mode: 'light' }, async (page, run) => {
      await run.goto('/d/ws/agenda/zoe/A1?asks=1&cards=cards-design&theme=studio-light');
      await page.waitForSelector('.fy-ask-head');
      await settled(page, { within: 30_000 });
      await page.getByRole('tab', { name: 'Design' }).click();
      const editor = page.getByRole('textbox', { name: 'Message' }).locator('visible=true').first();
      const typed = async (): Promise<string> => (await editor.innerText().catch(() => '')).trim();
      const read = () =>
        page.evaluate(() => {
          const shown = (selector: string) => {
            const element = document.querySelector(selector);
            if (element === null) return false;
            const box = element.getBoundingClientRect();
            return box.width > 0 && box.height > 0 && getComputedStyle(element).display !== 'none';
          };
          const approve = [...document.querySelectorAll('button')].find(each => /^Approve/u.test(each.textContent?.trim() ?? ''));
          const notNow = [...document.querySelectorAll('button')].find(each => /^Not now/u.test(each.textContent?.trim() ?? ''));
          const at = (element: Element | undefined) => Math.round(element?.getBoundingClientRect().top ?? -1);
          return {
            head: shown('.fy-ask-head'),
            cards: shown('[data-item-overview]'),
            tabs: shown('.kt-page-tabs'),
            bar: shown('[data-item-full-bar]'),
            approveOn: approve !== undefined && !(approve as HTMLButtonElement).disabled,
            sameRow: approve !== undefined && notNow !== undefined && at(approve) === at(notNow),
            inView: approve !== undefined && at(approve) > 0 && at(approve) < innerHeight,
            box: [...document.querySelectorAll('[data-live-editor], textarea')].some(each => each.getBoundingClientRect().height > 0),
            textTop: Math.round(document.querySelector('.fy-ask-sheet')?.getBoundingClientRect().top ?? -1),
          };
        });
      const item = await read();
      expect(item.head && item.tabs, 'the item has its head and tabs').toBe(true);
      throw new Error(JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('[data-live-editor], textarea, [aria-label="Message"]')].map(e => { const r = e.getBoundingClientRect(); let h = ''; for (let p: Element | null = e; p; p = p.parentElement) if ((p as HTMLElement).hidden || getComputedStyle(p).display === 'none' || p.hasAttribute('inert') || p.getAttribute('aria-hidden') === 'true') { h = p.className + '|' + p.tagName; break; } return [e.tagName, e.getAttribute('aria-label'), Math.round(r.width), Math.round(r.height), h]; }))));
      await editor.click();
      await editor.pressSequentially('my words');
      expect(await typed(), 'the words were typed').toContain('my words');
      await page.locator('[data-item-full="off"]').click();
      await settled(page, { within: 10_000 });
      expect(await typed(), 'and are there in full screen').toContain('my words');
      const fullScreen = await read();
      expect(fullScreen.head, 'no item head').toBe(false);
      expect(fullScreen.cards, 'no cards').toBe(false);
      expect(fullScreen.tabs, 'no tab row').toBe(false);
      expect(fullScreen.bar, 'the slim bar').toBe(true);
      expect(fullScreen.approveOn, 'Approve is pressable').toBe(true);
      expect(fullScreen.sameRow, 'the answers stand in one row').toBe(true);
      expect(fullScreen.inView, 'and in sight').toBe(true);
      expect(fullScreen.box, 'the message box is there').toBe(true);
      await run.shot(page, 'full-screen-390');
      await page.keyboard.press('Escape');
      await settled(page, { within: 10_000 });
      const back = await read();
      expect(back.head && back.tabs, 'Escape brings the item back').toBe(true);
      expect(await typed(), 'what was typed stays').toContain('my words');
      // The phone's back does the same.
      await page.locator('[data-item-full="off"]').click();
      await settled(page, { within: 10_000 });
      await page.goBack();
      await settled(page, { within: 10_000 });
      expect((await read()).head, 'the phone’s back returns to the item').toBe(true);
    });
  });
});
