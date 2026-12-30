/** MARK WORDS ON A PAGE AND PRESS THE QUOTE BUTTON, as a hand does it: a mouse drags over them, a phone's own marking sets them. */
import { expect } from 'bun:test';
import type { Page } from 'playwright-core';

/** The message box on the screen: a ferret and its open item keep one each, and one of them is out of sight. */
export const BOX = '.fy-composer-input-layer :is(textarea, .fy-live-editor):not([data-chat-foot="away"] *)';
export const BUTTON = '[data-quote-button]';

/**
 * The place of the words `text` on the screen, scrolled into view first; never the copy a message box holds, and never the plain text a page
 * draws while its rendered text is still on its way (`.fy-hm-awaited`): that part is taken out when the rendered text comes, and a mark on it goes with it.
 */
const placeOf = async (page: Page, text: string) => {
  const found = await page.waitForFunction(
    words => {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const start = (node.textContent ?? '').indexOf(words);
        const parent = node.parentElement;
        if (
          start < 0 ||
          parent === null ||
          parent.closest('script, style, textarea, .fy-composer, [hidden], [inert], .fy-hm-awaited') !== null
        )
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
        // What happens to the node the words stand in from now on (a page that writes it again collapses every mark on it, whoever made it).
        const w = window as unknown as { __moves?: string[]; __watch?: MutationObserver; __stamp?: number };
        w.__watch?.disconnect();
        w.__moves = [];
        w.__watch = new MutationObserver(list => {
          for (const change of list)
            if (
              change.target === node ||
              change.target === parent ||
              [...change.removedNodes].some(gone => gone === node || gone.contains(node))
            ) {
              const label = (item: Node | null | undefined) =>
                item instanceof Element
                  ? `${item.tagName}.${String(item.className).slice(0, 30)}`
                  : String(item?.nodeName);
              w.__moves?.push(
                `${change.type}@${Math.round(performance.now())} on ${label(change.target)} removed=${[...change.removedNodes].map(label).join(',').slice(0, 80)} added=${[...change.addedNodes].map(label).join(',').slice(0, 80)}`,
              );
            }
        });
        w.__watch.observe(document.body, { subtree: true, characterData: true, childList: true });
        w.__stamp = Math.round(performance.now());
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

export const mark = async (page: Page, text: string, phone: boolean) => {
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
  await page.waitForSelector(BUTTON, { timeout: 10_000 }).catch(async (error: unknown) => {
    // A button that never comes is either the rig or the page: say where the words lie and what the button was told, at that moment.
    const facts = await page.evaluate(selector => {
      const range = (window as unknown as { __words?: Range }).__words;
      const selection = window.getSelection();
      const node = document.querySelector<HTMLElement>(selector);
      const rect = (box: DOMRect | undefined) =>
        box === undefined ? null : [box.left, box.top, box.right, box.bottom].map(Math.round);
      const lines = range === undefined ? [] : [...range.getClientRects()];
      const seen = window.visualViewport;
      return {
        moves: ((window as unknown as { __moves?: string[] }).__moves ?? []).slice(0, 14),
        marked: (window as unknown as { __stamp?: number }).__stamp ?? null,
        now: Math.round(performance.now()),
        selected: selection?.toString().slice(0, 60) ?? null,
        rangeCount: selection?.rangeCount ?? 0,
        collapsed: selection?.rangeCount ? selection.getRangeAt(0).collapsed : null,
        rangeKept:
          range === undefined ? null : { collapsed: range.collapsed, connected: range.startContainer.isConnected },
        first: rect(lines[0]),
        last: rect(lines[lines.length - 1]),
        view: seen === null ? null : [seen.offsetLeft, seen.offsetTop, seen.width, seen.height].map(Math.round),
        scrollY: Math.round(window.scrollY),
        button:
          node === null
            ? 'none drawn'
            : {
                visibility: node.parentElement?.style.visibility,
                box: rect(node.getBoundingClientRect()),
                label: node.textContent,
              },
        buttons: document.querySelectorAll(selector).length,
      };
    }, BUTTON);
    for (const move of facts.moves) console.log(`MOVE ${move.slice(0, 300)}`);
    throw new Error(
      `the button never came: ${JSON.stringify({ ...facts, moves: facts.moves.length })} (${error instanceof Error ? error.message.split('\n')[0] : ''})`,
    );
  });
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

export const press = (page: Page, phone: boolean) => (phone ? page.tap(BUTTON) : page.click(BUTTON));
export const boxText = (page: Page) =>
  page
    .locator(BOX)
    .first()
    .evaluate(node => (node instanceof HTMLTextAreaElement ? node.value : (node as HTMLElement).innerText));
