/**
 * AN ITEM THAT IS CLOSED LEAVES A PLAIN MESSAGE BOX, in a real browser over the real app and the fake machine (`fixtures/mobile-scene.tsx?asks=1&cards=tonight`):
 * at 390 and 1280, whichever way it is closed (its X, Escape, Back), the box wears no sign and no question stands over it, the words begun under the item stand in
 * it, the number stays, and a reload changes nothing. A press on the number makes it a reply again. Set FY_CLOSEDITEM_SHOTS_DIR to keep pictures. Made-up words only.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Page } from 'playwright-core';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);
const scene = visualScene({
  entry: new URL('../integration/fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'CLOSEDITEM',
});
const HALF = 'And how far are you with';

/** The foot of the chat that is in use now: the chat's own box, or the item's. */
const foot = '[data-chat-foot="here"]';
const field = (page: Page) => page.locator(`${foot} .fy-composer-input-layer :is(textarea, .fy-live-editor)`).first();
const words = (page: Page): Promise<string> =>
  field(page).evaluate(each =>
    (each instanceof HTMLTextAreaElement ? each.value : (each as HTMLElement).innerText).trim(),
  );
const plain = async (page: Page): Promise<void> => {
  await page.waitForSelector(`${foot}[data-session-input]`);
  await settled(page, { within: 30_000 });
  expect(await page.locator('[data-chat-answers]').count(), 'no question over the box').toBe(0);
  expect(await page.locator(`${foot} [data-item-sign]`).count(), 'no sign in it').toBe(0);
  expect(await page.locator('[data-agenda-line]').isVisible(), 'the number stays').toBe(true);
};

const WAYS: readonly (readonly [string, (page: Page) => Promise<unknown>])[] = [
  ['its X', page => page.locator('[data-ask-page] button[aria-label="Close"]').first().click()],
  ['Escape', page => page.keyboard.press('Escape')],
  ['Back', page => page.goBack()],
];

describe('the message box once the item is closed', () => {
  for (const width of [390, 1280])
    for (const [name, close] of WAYS)
      it(`${width} px, closed by ${name}: a plain box with the words begun, also after a reload, and a reply again once it is opened`, () =>
        scene.open({ width, height: 800, scheme: 'light' }, async (page, run) => {
          await run.goto(
            '/d/ws/ferrets/zoe/chat?asks=1&cards=tonight&theme=studio-light&style=paint&palette=watercolour&mode=light',
          );
          await page.waitForSelector('[data-chat-answers] [data-answer]', { timeout: 60_000 });
          await page.locator('[data-chat-answers-open]').click();
          await page.waitForSelector(`${foot}[data-ask-reply] [data-item-sign] svg`);
          await settled(page, { within: 30_000 });
          await field(page).click();
          await page.keyboard.type(HALF);
          await run.shot(page, `${width}-${name.replaceAll(' ', '-')}-0-open`);
          await close(page);
          await plain(page);
          expect(await words(page), 'the half sentence goes on here').toBe(HALF);
          await run.shot(page, `${width}-${name.replaceAll(' ', '-')}-1-closed`);
          await page.reload();
          await page.waitForSelector('[data-agenda-line]', { timeout: 60_000 });
          await plain(page);
          expect(await words(page)).toBe(HALF);
          await page.locator('[data-agenda-line]').click();
          await page.waitForSelector(`${foot}[data-ask-reply] [data-item-sign] svg`);
          expect(await words(page), 'what waits in the chat is not taken along').toBe('');
          expect(run.errors).toEqual([]);
        }));
});
