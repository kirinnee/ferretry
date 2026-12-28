/**
 * QUOTE ON EVERY SURFACE, in a real browser over the real app and the fake machine (`fixtures/mobile-scene.tsx`): words marked with the mouse (1280) or by
 * a finger's selection (390) in the chat, an agenda item, its topic and a task; the one button stands at them, on the screen, in nobody's way; a press puts
 * them into the message box in front under their reference, or copies them where no box is. Set FY_QUOTE_SHOTS_DIR to keep pictures. Made-up words only.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Page } from 'playwright-core';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(180_000);
const scene = visualScene({
  entry: new URL('../integration/fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'QUOTE',
});

const BOX = '.fy-composer-input-layer :is(textarea, .fy-live-editor)';
const BUTTON = '[data-quote-button] button';

/** The place of the words `text` on the screen, scrolled into view first. */
const placeOf = async (page: Page, text: string) => {
  const found = await page.waitForFunction(
    words => {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const start = (node.textContent ?? '').indexOf(words);
        const parent = node.parentElement;
        if (start < 0 || parent === null || parent.closest('script, style, textarea, [hidden], [inert]') !== null)
          continue;
        parent.scrollIntoView({ block: 'center' });
        const range = document.createRange();
        range.setStart(node, start);
        range.setEnd(node, start + words.length);
        const lines = [...range.getClientRects()].map(each => each.toJSON() as DOMRect);
        const [first] = lines;
        const last = lines[lines.length - 1];
        if (first === undefined || last === undefined || first.width === 0) continue;
        (window as unknown as { __words: Range }).__words = range;
        return { first, last };
      }
      return null;
    },
    text,
    { timeout: 60_000 },
  );
  const place = await found.jsonValue();
  if (place === null) throw new Error(`"${text}" is not on the page`);
  return place;
};

const mark = async (page: Page, text: string, phone: boolean) => {
  const place = await placeOf(page, text);
  if (phone)
    await page.evaluate(() => {
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange((window as unknown as { __words: Range }).__words);
    });
  else {
    const { first, last } = place;
    await page.mouse.move(first.left + 1, first.top + first.height / 2);
    await page.mouse.down();
    await page.mouse.move(last.right - 2, last.top + last.height / 2, { steps: 6 });
    expect(await page.locator(BUTTON).count(), 'the button waits for the end of the drag').toBe(0);
    await page.mouse.move(last.right, last.top + last.height / 2);
    await page.mouse.up();
  }
  await page.waitForSelector(BUTTON, { timeout: 10_000 });
  const button = await page.locator(BUTTON).boundingBox();
  if (button === null) throw new Error('the button has no box');
  const { first, last } = place;
  const view = page.viewportSize() ?? { width: 0, height: 0 };
  expect(button.x, 'inside the screen').toBeGreaterThanOrEqual(0);
  expect(button.x + button.width, 'inside the screen').toBeLessThanOrEqual(view.width);
  if (phone) {
    expect(button.height, '44 px to touch').toBeGreaterThanOrEqual(44);
    expect(button.width, '44 px to touch').toBeGreaterThanOrEqual(44);
    expect(button.y, "under the words: the system's menu stands over them").toBeGreaterThanOrEqual(last.bottom + 20);
  } else expect(button.y + button.height <= first.top || button.y >= last.bottom, 'never on the words').toBe(true);
  const top = await page.evaluate(selector => {
    const node = document.querySelector(selector);
    const box = node?.getBoundingClientRect();
    if (node == null || box === undefined) return false;
    return node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
  }, BUTTON);
  expect(top, 'nothing lies over the button').toBe(true);
};

const press = (page: Page, phone: boolean) => (phone ? page.tap(BUTTON) : page.click(BUTTON));
const boxText = (page: Page) =>
  page
    .locator(BOX)
    .first()
    .evaluate(node => (node instanceof HTMLTextAreaElement ? node.value : (node as HTMLElement).innerText));

const PLACES = [
  {
    name: 'chat',
    path: '/d/ws/ferrets/zoe/chat?',
    words: 'every save looks expired',
    token: null,
  },
  {
    name: 'item',
    path: '/d/ws/agenda/zoe/A1?asks=1&cards=spec&topic=1&',
    words: 'The badge reads as an error today',
    token: '^A1',
  },
] as const;
const COPIED = [
  {
    name: 'topic',
    path: '/d/ws/topic/A7?topic=1&tab=page:status&',
    words: 'The badge is drawn in the menu',
    token: '#T7',
  },
  {
    name: 'task',
    path: '/d/ws/board/F1?',
    words: 'a dropped charge is money',
    token: '&F1',
  },
] as const;

describe('quote on every surface', () => {
  for (const scheme of ['dark', 'light'] as const)
    for (const width of [390, 1280]) {
      const phone = width === 390;
      const look = `theme=watercolour-${scheme}&style=paint&palette=watercolour&mode=${scheme}`;
      for (const place of PLACES)
        it(`${place.name} at ${width} px, ${scheme}: into the message box in front`, () =>
          scene.open({ width, height: 900, scheme }, async (page, run) => {
            await run.goto(`${place.path}${look}`);
            await page.waitForSelector(BOX, { timeout: 60_000 });
            await settled(page, { within: 30_000 });
            await mark(page, place.words, phone);
            expect(await page.locator(BUTTON).innerText()).toContain('Quote');
            await run.shot(page, `${place.name}-marked-${width}-${scheme}`);
            await press(page, phone);
            await page.waitForFunction(selector => document.querySelector(selector) === null, BUTTON);
            const wanted = place.token === null ? `> ${place.words}` : `${place.token}\n> ${place.words}`;
            const one = (await boxText(page)).replaceAll(/\n+/gu, '\n');
            expect(one).toContain(wanted);
            // A second quote stands under the first, and nothing is lost.
            await mark(page, place.words, phone);
            await press(page, phone);
            await page.waitForFunction(selector => document.querySelector(selector) === null, BUTTON);
            expect((await boxText(page)).split(place.words)).toHaveLength(3);
            await settled(page, { within: 30_000 });
            await run.shot(page, `${place.name}-quoted-${width}-${scheme}`);
            expect(run.errors).toEqual([]);
          }));
      for (const place of COPIED)
        it(`${place.name} at ${width} px, ${scheme}: copied with its reference where no box is`, () =>
          scene.open(
            { width, height: 900, scheme },
            async (page, run) => {
              await run.goto(`${place.path}${look}`);
              await settled(page, { within: 30_000 });
              await mark(page, place.words, phone);
              expect(await page.locator(BUTTON).innerText()).toContain('Copy quote');
              await run.shot(page, `${place.name}-marked-${width}-${scheme}`);
              await press(page, phone);
              await page.waitForSelector('[data-page-line="answer"]');
              expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
                `${place.token}\n> ${place.words}`,
              );
              await run.shot(page, `${place.name}-copied-${width}-${scheme}`);
              expect(run.errors).toEqual([]);
            },
            { context: { permissions: ['clipboard-read', 'clipboard-write'] } },
          ));
    }
});
