/**
 * THE MENU OF A CHAT LINE IS NOT COVERED BY THE BAR (a waiting message on a phone, 26 Dec: its menu opened at 603 to 777 of 844 px,
 * the chat ends at 656, Cancel lay under the Agenda button and Copy text under the message box). In real Chrome with a touch screen
 * (fixtures/phone-menu-scene.tsx): the menu of the LAST and of the second last line, at 390 and at 360 wide, once with a lower
 * window (the keyboard): at the middle of EVERY entry the thing on top is that entry; a real tap on Cancel chooses Cancel; a tap
 * beside the menu closes it and does not press the button under it.
 * NOT tried: a real phone.
 */
import { beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Browser, Page } from 'playwright-core';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);

let browser: Browser;
let origin = '';
const sceneHost = visualScene({ entry: new URL('./fixtures/phone-menu-scene.tsx', import.meta.url).pathname });

beforeAll(async () => {
  browser = await sharedChromium();
  origin = sceneHost.origin();
}, 400_000);

const open = async (width: number, height: number, line: 'last' | 'second-last', touch = true) => {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 2,
    hasTouch: touch,
    isMobile: touch,
    colorScheme: 'light',
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(15_000);
  await tab.goto(`${origin}/?theme=studio-light`);
  await tab.waitForSelector(`[data-line="${line}"]`, { timeout: 30_000 });
  await settled(tab, { within: 30_000 });
  if (touch) await tab.locator(`[data-line="${line}"]`).tap();
  else await tab.locator(`[data-line="${line}"]`).click();
  await tab.waitForSelector('[role="menu"]');
  return { tab, close: async () => await context.close() };
};

/** What is on top at the middle of each entry: the entry's own key, or what lies there instead. */
const topAtEntries = (tab: Page): Promise<{ key: string; top: string }[]> =>
  tab.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).map(entry => {
      const box = entry.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      const inside = hit?.closest('[role="menuitem"]');
      return {
        key: entry.dataset.menuKey ?? '',
        top:
          inside === entry
            ? 'itself'
            : (hit?.tagName ?? 'nothing') + (hit?.getAttribute('data-agenda') !== null ? ' agenda' : ''),
      };
    }),
  );

const allOnTop = (hits: { key: string; top: string }[]): void => {
  expect(hits.map(hit => hit.key)).toEqual(['Edit', 'Cancel', 'Copy text']);
  expect(hits.filter(hit => hit.top !== 'itself')).toEqual([]);
};

describe('the menu of a chat line on a phone', () => {
  for (const [width, height] of [
    [390, 844],
    [360, 780],
  ] as const) {
    it(`last line, ${width} wide: every entry is on top and can be pressed`, async () => {
      const { tab, close } = await open(width, height, 'last');
      try {
        allOnTop(await topAtEntries(tab));
        await tab.locator('[data-menu-key="Cancel"]').tap();
        expect(await tab.evaluate(() => document.querySelector('[data-chosen]')?.getAttribute('data-chosen'))).toBe(
          'Cancel',
        );
      } finally {
        await close();
      }
    });
  }

  it('second last line, 390 wide: every entry is on top', async () => {
    const { tab, close } = await open(390, 844, 'second-last');
    try {
      allOnTop(await topAtEntries(tab));
    } finally {
      await close();
    }
  });

  it('last line with a lower window (the keyboard): it stays open and every entry is on top', async () => {
    const { tab, close } = await open(390, 844, 'last');
    try {
      await tab.setViewportSize({ width: 390, height: 544 });
      await tab.waitForTimeout(600);
      expect(await tab.evaluate(() => document.querySelector('[data-open]')?.getAttribute('data-open'))).toBe('yes');
      allOnTop(await topAtEntries(tab));
    } finally {
      await close();
    }
  });

  it('1280 wide with a mouse (a laptop): every entry is on top and a real click on Cancel chooses Cancel', async () => {
    const { tab, close } = await open(1280, 800, 'last', false);
    try {
      allOnTop(await topAtEntries(tab));
      await tab.locator('[data-menu-key="Cancel"]').click();
      expect(await tab.evaluate(() => document.querySelector('[data-chosen]')?.getAttribute('data-chosen'))).toBe(
        'Cancel',
      );
    } finally {
      await close();
    }
  });

  it('a tap on the bar beside the menu closes it and does not press the Agenda button', async () => {
    const { tab, close } = await open(390, 844, 'last');
    try {
      const agenda = await tab.locator('[data-agenda]').boundingBox();
      await tab.touchscreen.tap((agenda?.x ?? 0) + 4, (agenda?.y ?? 0) + (agenda?.height ?? 0) / 2);
      await tab.waitForTimeout(300);
      expect(await tab.evaluate(() => document.querySelector('[data-open]')?.getAttribute('data-open'))).toBe('no');
      expect(await tab.evaluate(() => document.querySelector('[data-chosen]')?.getAttribute('data-chosen'))).toBe('');
    } finally {
      await close();
    }
  });
});
