/**
 * THE PHONE'S FERRET LIST KEEPS ITS PLACE (23 Dec 2026): `/d/ws/ferrets` at 390x844 with 45 fake ferrets, in a real browser over the REAL app
 * (`fixtures/mobile-scene.tsx`, `?crowd=40` adds the ferrets, `scroll=real` gives the shell the tab's real scroll memory; a scene
 * keeps none otherwise). Scroll far down the list, open a chat, come back, and the same row stands at the same place:
 *   - by the screen's own way (Menu, then the Ferrets place in the drawer),
 *   - by the browser's Back,
 *   - with the first item of the ferret, which opens over its chat by itself: closed by its X, by Back or by a press on the chat's head, once,
 *   - from a ferret that has nothing for the person: straight to its chat, and one Back is the list,
 *   - after an old chat, another page and a fresh load (an old chat is not the last word),
 *   - a chat from a link, then its neighbours (the first return puts the ferret in sight, every later one keeps that place).
 * The put-back's own rules (a list that got shorter, a changed list, the end for sure) are unit cases (`putBack()`, no browser).
 *
 * Every wait is for a STATE (the put-back over, and the list at rest: its offset and height unchanged for 30 frames), never for a longer time: under load a
 * wheel's smooth scroll is still running after a fixed wait, and "before" would be measured too early.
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

/** Where the list stands: its offset, and the first row that is WHOLLY in its window (a half-cut row is scrolled into view by a tap). */
const place = (tab: Page) =>
  tab.evaluate(() => {
    const list = document.querySelector('.fy-sbar__list');
    const box = list?.getBoundingClientRect();
    const rows = [...document.querySelectorAll('[data-sbar-session]')];
    const first = rows.find(row => box !== undefined && row.getBoundingClientRect().top >= box.top - 0.5);
    return { top: Math.round(list?.scrollTop ?? -1), first: first?.getAttribute('data-sbar-session') ?? null };
  });

/** The list at rest: offset and height unchanged for 30 frames in a row (a state, not a time). */
const rest = (tab: Page): Promise<unknown> =>
  tab.evaluate(
    () =>
      new Promise<void>(done => {
        let last = '';
        let same = 0;
        const tick = (): void => {
          const list = document.querySelector('.fy-sbar__list');
          const now = list === null ? '' : `${list.scrollTop}/${list.scrollHeight}`;
          same = now === last ? same + 1 : 0;
          last = now;
          if (same >= 30) done();
          else requestAnimationFrame(tick);
        };
        tick();
      }),
  );

const inSight = (tab: Page, ferret: string) =>
  tab.evaluate(id => {
    const list = document.querySelector('.fy-sbar__list')?.getBoundingClientRect();
    const row = document.querySelector(`[data-sbar-session="${id}"]`)?.getBoundingClientRect();
    return list !== undefined && row !== undefined && row.bottom > list.top && row.top < list.bottom;
  }, ferret);

/**
 * The wheel over the list, down into the MIDDLE (offset 900 of a list that ends at 1320), and the list at rest. Not to the foot: a line under
 * the list ("Older or other ferrets may be missing.", "Can't reach this machine", "saved at") is 34 px high and makes the foot 34 px lower
 * while it stands, so the foot is not one place; in the middle a line below moves nothing.
 */
const scrollDown = async (tab: Page): Promise<void> => {
  const row = await tab.locator('[data-sbar-session]').first().boundingBox();
  if (row === null) throw new Error('no ferret row on screen');
  await tab.mouse.move(row.x + row.width / 2, row.y + row.height / 2);
  for (let step = 0; step < 3; step += 1) await tab.mouse.wheel(0, 300);
  await rest(tab);
};

/**
 * Leaves the list for a ferret's chat and says where the list stood THE MOMENT it was left: the place is read and the row's link is
 * clicked in one browser task, so nothing (a wheel still gliding, a scroll-into-view of the click itself) can sit between "where it
 * was" and "where it was left".
 */
const toChat = async (tab: Page, ferret: string): Promise<{ top: number; first: string | null }> => {
  const left = await tab.evaluate(id => {
    const list = document.querySelector('.fy-sbar__list');
    const box = list?.getBoundingClientRect();
    const rows = [...document.querySelectorAll('[data-sbar-session]')];
    const first = rows.find(row => box !== undefined && row.getBoundingClientRect().top >= box.top - 0.5);
    const row = document.querySelector(`[data-sbar-session="${id}"]`);
    const link = row?.querySelector('a') ?? row;
    if (!(link instanceof HTMLElement)) throw new Error(`no row for ${id}`);
    link.click();
    return { top: Math.round(list?.scrollTop ?? -1), first: first?.getAttribute('data-sbar-session') ?? null };
  }, ferret);
  await tab.waitForSelector('[data-composer-send]', { timeout: 30_000 });
  await settled(tab, { within: 30_000 });
  return left;
};

/** The ferret's first item stands over its chat (every ferret of this world has questions): the way from the list goes through it. */
const ITEM = '.fy-overlay [data-ask-page]';
const LEAVE = {
  x: (tab: Page) => tab.locator('[data-ask-close]').click(),
  back: (tab: Page) => tab.goBack(),
  /** The head of a ferret's chat stays in sight over an item of its OWN: the first press there closes the item, whatever stands under it. */
  head: async (tab: Page) => {
    const menu = await tab.locator('button[data-chat-menu]').boundingBox();
    if (menu === null) throw new Error('no Menu button in sight over the item');
    await tab.mouse.click(menu.x + menu.width / 2, menu.y + menu.height / 2);
  },
} as const;
/** The chat's head: in sight over the item, never in reach of Tab or a screen reader there, and in use again as soon as the item is gone. */
const headInUse = (tab: Page): Promise<readonly boolean[]> =>
  tab.evaluate(() =>
    ['[data-chat-menu]', '[data-ferret-header]', '[data-phone-tab-row]'].map(part => {
      const found = document.querySelector(part);
      if (found === null) throw new Error(`no ${part} in the chat's head`);
      return found.closest('[inert]') === null;
    }),
  );
const leaveItem = async (tab: Page, by: keyof typeof LEAVE, tapped: string): Promise<void> => {
  await tab.waitForSelector(ITEM, { timeout: 30_000 });
  await settled(tab, { within: 30_000 });
  expect(await headInUse(tab), 'the head under the item: Menu, the ferret, its tabs').toEqual([false, false, false]);
  await LEAVE[by](tab);
  await tab.waitForSelector(ITEM, { state: 'detached' });
  await settled(tab, { within: 30_000 });
  expect(await headInUse(tab), 'the head again, the item gone').toEqual([true, true, true]);
  expect(new URL(tab.url()).pathname, 'the chat of the ferret that was tapped').toBe(`/d/ws/ferrets/${tapped}/chat`);
  expect(await tab.locator(ITEM).count(), 'the item does not come up again').toBe(0);
};

const LIST = '/d/ws/ferrets?crowd=40&theme=studio-light&scroll=real';

/** The screen's own way from a chat to the list: the Menu button, then the Ferrets place in the drawer (a chat draws no bottom bar). */
const viaMenu = async (tab: Page): Promise<void> => {
  await tab.click('button[data-chat-menu]');
  await tab.waitForSelector('.fy-drawer--overlay');
  await tab.locator('.fy-drawer--overlay a[href$="/ferrets"]').first().click();
};

/** Back on the list page: drawn, the put-back over (the list says so: `data-list-place` is `holding` while it holds), and at rest. */
const back = async (tab: Page): Promise<void> => {
  await ready(tab);
  await tab.waitForFunction(
    () => document.querySelector('.fy-sbar__list')?.getAttribute('data-list-place') !== 'holding',
    undefined,
    {
      timeout: 15_000,
    },
  );
  await rest(tab);
  expect(await tab.locator(ITEM).count(), 'the list alone, no item').toBe(0);
};

const same = (after: { top: number; first: string | null }, before: { top: number; first: string | null }): void => {
  expect(after.first, 'the same row').toBe(before.first);
  expect(Math.abs(after.top - before.top), 'at the same place').toBeLessThanOrEqual(2);
};

describe('the phone list keeps its place after a chat', () => {
  it.concurrent('comes back by the Menu and the Ferrets place on the screen to the same row, at the same place', async () => {
    const { tab, problems, close } = await open(LIST);
    try {
      await ready(tab);
      await scrollDown(tab);
      const seen = await place(tab);
      expect(seen.top, 'the list really scrolled').toBeGreaterThan(500);
      const before = await toChat(tab, seen.first ?? '');
      await leaveItem(tab, 'x', seen.first ?? '');
      await viaMenu(tab);
      await back(tab);
      same(await place(tab), before);
      expect(problems, 'the page threw or logged an error').toEqual([]);
    } finally {
      await close();
    }
  });

  it.concurrent("comes back by the browser's Back to the same row, at the same place: over the ferret's item two Backs, from a ferret with nothing for the person one", async () => {
    for (const item of [true, false]) {
      const { tab, problems, close } = await open(item ? LIST : `${LIST}&asksOf=zoe`);
      try {
        await ready(tab);
        await scrollDown(tab);
        const seen = await place(tab);
        expect(seen.top).toBeGreaterThan(500);
        const before = await toChat(tab, seen.first ?? '');
        if (item) await leaveItem(tab, 'back', seen.first ?? '');
        else expect(await tab.locator(ITEM).count(), 'nothing for the person: the chat at once').toBe(0);
        await tab.goBack();
        await back(tab);
        same(await place(tab), before);
        expect(problems).toEqual([]);
      } finally {
        await close();
      }
    }
  });

  it.concurrent('an OLD chat does not pull the list: chat, back, scroll elsewhere, another page, back, then a fresh load: same row, same place', async () => {
    const { tab, problems, close } = await open(LIST);
    try {
      await ready(tab);
      await toChat(tab, 'zoe'); // opened from the top of the list
      await leaveItem(tab, 'head', 'zoe');
      await viaMenu(tab);
      await back(tab);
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
      await back(tab);
      same(await place(tab), before);
      await tab.goto(`${origin}${LIST}`); // a fresh load (the in-app link drops the scene's ?crowd, which a reload would keep out)
      await back(tab);
      same(await place(tab), before);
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
      await back(tab);
      const first = await place(tab);
      expect(await inSight(tab, 'fx12'), 'the ferret just left is in sight').toBe(true);
      for (let neighbour = 0; neighbour < 2; neighbour += 1) {
        const next = (await place(tab)).first ?? '';
        await toChat(tab, next);
        await leaveItem(tab, 'x', next);
        await viaMenu(tab);
        await back(tab);
        same(await place(tab), first);
      }
      expect(problems).toEqual([]);
    } finally {
      await close();
    }
  });
});
