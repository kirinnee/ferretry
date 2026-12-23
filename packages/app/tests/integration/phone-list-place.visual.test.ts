/**
 * THE PHONE'S FERRET LIST KEEPS ITS PLACE (23 Dec 2026): `/d/ws/ferrets` at 390x844 with 45 fake ferrets, in a real browser over the REAL app
 * (`fixtures/mobile-scene.tsx`, `?crowd=40` adds the ferrets, `scroll=real` gives the shell the tab's real scroll memory; a scene
 * keeps none otherwise). Scroll far down the list, open a chat, come back, and the same row stands at the same place:
 *   - by the screen's own way (Menu, then the Ferrets place in the drawer),
 *   - by the browser's Back,
 *   - a chat opened from a link has no place to come back to: the list starts at the top, no error,
 *   - the list changed meanwhile (the stored number points at other rows): the ferret the reader was just in is brought into sight.
 */
import { beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Browser, Page } from 'playwright-core';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';
import { watchPageProblems } from '../support/browser/page-problems.ts';

setDefaultTimeout(120_000);

let browser: Browser;
let origin = '';
const sceneHost = visualScene({ entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname });
beforeAll(async () => {
  browser = await sharedChromium();
  origin = sceneHost.origin();
}, 400_000);

const open = async (path: string, seed?: string) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
    colorScheme: 'light',
  });
  if (seed !== undefined)
    await context.addInitScript(value => window.sessionStorage.setItem('fy:app:scroll', value), seed);
  const tab = await context.newPage();
  tab.setDefaultTimeout(20_000);
  tab.setDefaultNavigationTimeout(45_000);
  const problems = watchPageProblems(tab);
  await tab.goto(`${origin}${path}`);
  return { tab, problems, close: async () => await context.close() };
};

const ready = async (tab: Page): Promise<void> => {
  await tab.waitForSelector('[data-sbar-session]', { timeout: 30_000 });
  await settled(tab, { within: 30_000 });
};

/** Where the list stands: its offset, and the first row that is in its window. */
const place = (tab: Page) =>
  tab.evaluate(() => {
    const list = document.querySelector('.fy-sbar__list');
    const box = list?.getBoundingClientRect();
    const rows = [...document.querySelectorAll('[data-sbar-session]')];
    const first = rows.find(row => box !== undefined && row.getBoundingClientRect().bottom > box.top + 1);
    return { top: Math.round(list?.scrollTop ?? -1), first: first?.getAttribute('data-sbar-session') ?? null };
  });

const inSight = (tab: Page, ferret: string) =>
  tab.evaluate(id => {
    const list = document.querySelector('.fy-sbar__list')?.getBoundingClientRect();
    const row = document.querySelector(`[data-sbar-session="${id}"]`)?.getBoundingClientRect();
    return list !== undefined && row !== undefined && row.bottom > list.top && row.top < list.bottom;
  }, ferret);

/** The wheel over the list, down to the foot, and the list's rest. */
const scrollDown = async (tab: Page): Promise<void> => {
  const row = await tab.locator('[data-sbar-session]').first().boundingBox();
  if (row === null) throw new Error('no ferret row on screen');
  await tab.mouse.move(row.x + row.width / 2, row.y + row.height / 2);
  for (let step = 0; step < 7; step += 1) await tab.mouse.wheel(0, 300);
  await tab.evaluate(() => new Promise(done => setTimeout(done, 700)));
};

const toChat = async (tab: Page, ferret: string): Promise<void> => {
  await tab.locator(`[data-sbar-session="${ferret}"]`).first().click();
  await tab.waitForSelector('[data-composer-send]', { timeout: 30_000 });
  await settled(tab, { within: 30_000 });
};

const LIST = '/d/ws/ferrets?crowd=40&theme=studio-light&scroll=real';

/** The screen's own way from a chat to the list: the Menu button, then the Ferrets place in the drawer (a chat draws no bottom bar). */
const viaMenu = async (tab: Page): Promise<void> => {
  await tab.click('button[data-chat-menu]');
  await tab.waitForSelector('.fy-drawer--overlay');
  await tab.locator('.fy-drawer--overlay a[href$="/ferrets"]').first().click();
};

describe('the phone list keeps its place after a chat', () => {
  it.concurrent('comes back by the Menu and the Ferrets place on the screen to the same row, at the same place', async () => {
    const { tab, problems, close } = await open(LIST);
    try {
      await ready(tab);
      await scrollDown(tab);
      const before = await place(tab);
      expect(before.top, 'the list really scrolled').toBeGreaterThan(500);
      await toChat(tab, before.first ?? '');
      await viaMenu(tab);
      await ready(tab);
      await tab.evaluate(() => new Promise(done => setTimeout(done, 900)));
      const after = await place(tab);
      expect(after.first, 'the same row').toBe(before.first);
      expect(Math.abs(after.top - before.top), 'at the same place').toBeLessThanOrEqual(2);
      expect(problems, 'the page threw or logged an error').toEqual([]);
    } finally {
      await close();
    }
  });

  it.concurrent("comes back by the browser's Back to the same row, at the same place", async () => {
    const { tab, problems, close } = await open(LIST);
    try {
      await ready(tab);
      await scrollDown(tab);
      const before = await place(tab);
      expect(before.top).toBeGreaterThan(500);
      await toChat(tab, before.first ?? '');
      await tab.goBack();
      await ready(tab);
      await tab.evaluate(() => new Promise(done => setTimeout(done, 900)));
      const after = await place(tab);
      expect(after.first).toBe(before.first);
      expect(Math.abs(after.top - before.top)).toBeLessThanOrEqual(2);
      expect(problems).toEqual([]);
    } finally {
      await close();
    }
  });

  it.concurrent('a chat opened from a link has no place to come back to: the list starts at the top, with no error', async () => {
    const { tab, problems, close } = await open('/d/ws/ferrets/fx28/chat?crowd=40&theme=studio-light&scroll=real');
    try {
      await tab.waitForSelector('[data-composer-send]', { timeout: 30_000 });
      await settled(tab, { within: 30_000 });
      await viaMenu(tab);
      await ready(tab);
      await tab.evaluate(() => new Promise(done => setTimeout(done, 900)));
      expect((await place(tab)).top, 'a first visit starts at the top').toBe(0);
      expect(problems).toEqual([]);
    } finally {
      await close();
    }
  });

  it.concurrent('when the list changed meanwhile, the ferret the reader was just in is in sight', async () => {
    // A number from an earlier visit that now points far from the ferret the reader was just in (a row above came or went).
    const seed = JSON.stringify({
      order: ['list:ws', 'chat:["ws","fx12"]'],
      places: { 'list:ws': { top: 1320 }, 'chat:["ws","fx12"]': { top: 0, atLatest: true } },
    });
    const { tab, problems, close } = await open(LIST, seed);
    try {
      await ready(tab);
      await tab.evaluate(() => new Promise(done => setTimeout(done, 900)));
      expect((await place(tab)).top, 'the list did not stay at the top').toBeGreaterThan(100);
      expect(await inSight(tab, 'fx12'), 'its row is in sight').toBe(true);
      expect(problems).toEqual([]);
    } finally {
      await close();
    }
  });

  it.concurrent('an OLD chat does not pull the list: chat, back, scroll elsewhere, another page, back: same row, same place', async () => {
    const { tab, problems, close } = await open(LIST);
    try {
      await ready(tab);
      await toChat(tab, 'zoe'); // opened from the top of the list
      await viaMenu(tab);
      await ready(tab);
      await scrollDown(tab);
      const before = await place(tab);
      expect(before.top).toBeGreaterThan(500);
      await tab.click('[data-slot="phone-title"] button[aria-label="Menu"]');
      await tab.waitForSelector('.fy-drawer--overlay');
      await tab.locator('.fy-drawer--overlay a[href$="/insights"]').first().click(); // another page
      await tab.waitForSelector('[data-slot="phone-title"]');
      await tab.click('[data-slot="phone-title"] button[aria-label="Menu"]');
      await tab.waitForSelector('.fy-drawer--overlay');
      await tab.locator('.fy-drawer--overlay a[href$="/ferrets"]').first().click();
      await ready(tab);
      await tab.evaluate(() => new Promise(done => setTimeout(done, 900)));
      const after = await place(tab);
      expect(after.first, 'the same row, not the old chat').toBe(before.first);
      expect(Math.abs(after.top - before.top)).toBeLessThanOrEqual(2);
      expect(problems).toEqual([]);
    } finally {
      await close();
    }
  });

  it.concurrent('a list that got shorter lands at its foot at once, with no late jump', async () => {
    const seed = JSON.stringify({ order: ['list:ws'], places: { 'list:ws': { top: 5000 } } }); // one row less than when it was left
    const { tab, problems, close } = await open(LIST, seed);
    try {
      await tab.waitForSelector('[data-sbar-session]', { timeout: 30_000 });
      await tab.evaluate(() => new Promise(done => setTimeout(done, 700)));
      const atFoot = () =>
        tab.evaluate(() => {
          const list = document.querySelector('.fy-sbar__list');
          return list !== null && list.scrollTop + list.clientHeight >= list.scrollHeight - 1;
        });
      expect(await atFoot(), 'at the foot within a moment, not after 4 s').toBe(true);
      await tab.evaluate(() => new Promise(done => setTimeout(done, 4_500)));
      expect(await atFoot(), 'still there').toBe(true);
      expect(problems).toEqual([]);
    } finally {
      await close();
    }
  });

  it.concurrent('chat, back, scroll elsewhere, then a reload: the same place (an old chat is not the last word)', async () => {
    const { tab, problems, close } = await open(LIST);
    try {
      await ready(tab);
      await toChat(tab, 'zoe');
      await tab.goBack();
      await ready(tab);
      await scrollDown(tab);
      const before = await place(tab);
      expect(before.top).toBeGreaterThan(500);
      await tab.reload();
      await ready(tab);
      await tab.evaluate(() => new Promise(done => setTimeout(done, 900)));
      const after = await place(tab);
      expect(after.first, 'the same row').toBe(before.first);
      expect(Math.abs(after.top - before.top)).toBeLessThanOrEqual(2);
      expect(problems).toEqual([]);
    } finally {
      await close();
    }
  });

  it.concurrent('a chat from a link, then its neighbours: the list stays where the first return put it', async () => {
    // Left at the foot, then a chat opened from a link: the first return brings that ferret into sight, and every later return keeps that place.
    const seed = JSON.stringify({
      order: ['list:ws', 'chat:["ws","fx12"]'],
      places: { 'list:ws': { top: 1320 }, 'chat:["ws","fx12"]': { top: 0, atLatest: true } },
    });
    const { tab, problems, close } = await open(
      '/d/ws/ferrets/fx12/chat?crowd=40&theme=studio-light&scroll=real',
      seed,
    );
    try {
      await tab.waitForSelector('[data-composer-send]', { timeout: 30_000 });
      await settled(tab, { within: 30_000 });
      await viaMenu(tab);
      await ready(tab);
      await tab.evaluate(() => new Promise(done => setTimeout(done, 1200)));
      const first = await place(tab);
      expect(await inSight(tab, 'fx12'), 'the ferret just left is in sight').toBe(true);
      for (let neighbour = 0; neighbour < 2; neighbour += 1) {
        const row = (await place(tab)).first ?? '';
        await toChat(tab, row);
        await viaMenu(tab);
        await ready(tab);
        await tab.evaluate(() => new Promise(done => setTimeout(done, 1200)));
        const again = await place(tab);
        expect(again.first, 'the same row on every return').toBe(first.first);
        expect(Math.abs(again.top - first.top)).toBeLessThanOrEqual(2);
      }
      expect(problems).toEqual([]);
    } finally {
      await close();
    }
  });
});
