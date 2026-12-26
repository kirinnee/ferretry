/**
 * THE + MENU SURVIVES THE PHONE'S KEYBOARD (Kirin, 25 Dec, on an Android phone: "where + triggers keyboard which cancels the context
 * menu"). A menu with a filter field put the focus into it, the keyboard came up, the window got shorter and the menu was closed by
 * that resize. In real Chrome with a touch screen at 390 wide (fixtures/context-menu-keyboard-scene.tsx):
 *   - a tap on the + opens the menu and it STAYS open, the field is not focused by itself (nothing raises the keyboard);
 *   - the window then gets 300 px lower (what the keyboard does): the menu is still open and every row can be reached;
 *   - tapping the field is the person's choice to type: it keeps the focus;
 *   - another WIDTH (the device turned) still closes it.
 * NOT tried: a real Android keyboard (this resizes the window the way it does).
 */
import { beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Browser } from 'playwright-core';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);

let browser: Browser;
let origin = '';
const sceneHost = visualScene({
  entry: new URL('./fixtures/context-menu-keyboard-scene.tsx', import.meta.url).pathname,
});

beforeAll(async () => {
  browser = await sharedChromium();
  origin = sceneHost.origin();
}, 400_000);

const open = async () => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
    colorScheme: 'light',
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(15_000);
  await tab.goto(`${origin}/?theme=studio-light`);
  await tab.waitForSelector('[data-plus]', { timeout: 30_000 });
  await settled(tab, { within: 30_000 });
  await tab.locator('[data-plus]').tap();
  await tab.waitForSelector('[role="menu"]');
  return { tab, close: async () => await context.close() };
};

const isOpen = (tab: Awaited<ReturnType<typeof open>>['tab']): Promise<boolean> =>
  tab.evaluate(() => document.querySelector('[data-open]')?.getAttribute('data-open') === 'yes');

describe('the + menu on a phone with a keyboard', () => {
  it('opens and stays, without taking the focus into its field', async () => {
    const { tab, close } = await open();
    try {
      await tab.waitForTimeout(600);
      expect(await isOpen(tab)).toBe(true);
      expect(await tab.evaluate(() => document.activeElement?.tagName)).not.toBe('INPUT');
    } finally {
      await close();
    }
  });

  it('a window 300 px lower (the keyboard) leaves it open and every row reachable', async () => {
    const { tab, close } = await open();
    try {
      await tab.setViewportSize({ width: 390, height: 544 });
      await tab.waitForTimeout(600);
      expect(await isOpen(tab)).toBe(true);
      const rows = tab.locator('[role="menuitem"]');
      expect(await rows.count()).toBe(12);
      for (let index = 0; index < 12; index += 1) {
        await rows.nth(index).scrollIntoViewIfNeeded();
        const box = await rows.nth(index).boundingBox();
        expect(box, `row ${index + 1}`).not.toBeNull();
        expect(
          (box?.y ?? -1) >= 0 && (box?.y ?? 0) + (box?.height ?? 0) <= 544,
          `row ${index + 1} inside the lower window`,
        ).toBe(true);
      }
    } finally {
      await close();
    }
  });

  it('a tap on the field keeps the focus there, and the menu stays', async () => {
    const { tab, close } = await open();
    try {
      await tab.locator('[data-menu-filter]').tap();
      await tab.setViewportSize({ width: 390, height: 544 });
      await tab.waitForTimeout(600);
      expect(await isOpen(tab)).toBe(true);
      expect(await tab.evaluate(() => document.activeElement?.getAttribute('data-menu-filter') !== null)).toBe(true);
    } finally {
      await close();
    }
  });

  it('another width (the device turned) closes it', async () => {
    const { tab, close } = await open();
    try {
      await tab.setViewportSize({ width: 844, height: 390 });
      await tab.waitForTimeout(600);
      expect(await isOpen(tab)).toBe(false);
    } finally {
      await close();
    }
  });
});
