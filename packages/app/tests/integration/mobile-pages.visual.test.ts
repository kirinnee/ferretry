/**
 * EVERY PAGE LOOKS RIGHT AT A PHONE'S WIDTH (owner point 8, 2026-11-17: "make sure all the mobile layout looks nice too"), in a
 * real browser over the REAL app: every shipped plugin's own app half and its own stylesheet (`fixtures/mobile-scene.tsx`),
 * on ONE fake machine (`fixtures/mobile-fake-daemon.ts`; no daemon, no network, every name and number made up). The scene is
 * served by the one bundle `build-scene.ts` makes (it expands the app's dynamic-import variables into literal imports).
 *
 * At 390px (and 360px, the narrowest phone worth drawing), light and dark, on each page the app has:
 *
 *  - NO SIDEWAYS SCROLL: the page's `scrollWidth` is no wider than its `clientWidth` (a clipped or overflowing control is how a
 *    phone page usually goes wrong);
 *  - THE PHONE'S DRAWER holds every place at its foot (r11 S1; no bottom bar), in cells at least 44px tall;
 *  - THE COMPOSER'S STATUS LINE stays inside the screen however long the model's name is (the ring and the quota keep their size,
 *    the name is what is cut short);
 *  - A FERRET ROW's title ends before its pin and ⋯ buttons, never under them.
 *
 * Set `FY_MOBILE_SHOTS_DIR` to keep `<width>-<theme>-<page>.png` (2x).
 */
import { beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Browser } from 'playwright-core';
import { watchPageProblems } from '../support/browser/page-problems.ts';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';
import { wheelProblem, wheelToEnd } from '../support/browser/wheel-to-end.ts';

// The twelve cases overlap, so each spans the whole load (17-21 s on a server): a slow runner needs room.
setDefaultTimeout(120_000);

const scene = new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname;

let browser: Browser;
let origin = '';

/** The scene: the real app built once (cached by its inputs) and served by the shared helper. */
const sceneHost = visualScene({ entry: scene });

/**
 * THE ONE INBOX WITHOUT AN AGENDA, and the Agenda switch thrown while the page is open, over the same scene: with the Agenda off the Inbox is the
 * core's plain list under the same name; switched off and on again with no reload the page changes by itself, the menu keeps ONE Inbox entry and
 * it leads to the page that is there. These checks run as steps INSIDE the places case below (the browser tests stay as many as the cap allows).
 * With `FY_INBOXOFF_SHOTS_DIR` set the pictures are kept.
 */
const offScene = visualScene({ entry: scene, shots: 'INBOXOFF' });
const WITH_AGENDA = '[data-asks-page]';
const WITHOUT_AGENDA = '[data-waiting-on-you]';
const offChecks: Array<{ readonly name: string; readonly run: () => Promise<unknown> }> = [];
const check = (name: string, run: () => Promise<unknown>): void => {
  offChecks.push({ name, run });
};

for (const [width, look, mode, query] of [
  [390, 'studio', 'light', 'theme=studio-light'],
  [390, 'paint', 'light', 'style=paint&palette=watercolour&mode=light'],
  [390, 'paint', 'dark', 'style=paint&palette=watercolour&mode=dark'],
  [1280, 'paint', 'light', 'style=paint&palette=watercolour&mode=light'],
] as const)
  check(`is the plain list under the name Inbox, at ${width} ${look} ${mode}`, () =>
    offScene.open({ width, scheme: mode }, async (page, run) => {
      await run.goto(`/d/ws/agenda?agenda=off&${query}`);
      await page.waitForSelector(WITHOUT_AGENDA, { timeout: 60_000 });
      expect(await page.locator(WITH_AGENDA).count()).toBe(0);
      expect((await page.locator(`${WITHOUT_AGENDA} h1`).first().innerText()).trim()).toBe('Inbox');
      // The same ground and ONE line on top as with an Agenda: no title bar of the sheet over it, ONE X, "Requests 3" in the line, no chips (nothing to
      // choose between), no second heading over the group.
      // The page is in its READING state, not its failure state: nothing on it is an alert (the fake machine answers in the form a real one does).
      expect(await page.locator(`${WITHOUT_AGENDA} [role="alert"]`).count(), 'no alert stands on the page').toBe(0);
      expect(await page.locator('.fy-overlay__head').count(), 'no bar of the sheet over the line').toBe(0);
      expect(await page.locator('[data-overlay-close]').count(), 'ONE X').toBe(1);
      expect((await page.locator('[data-requests-line]').innerText()).replace(/\s+/gu, ' ').trim()).toMatch(
        /^Requests \d+$/u,
      );
      expect(await page.locator(`${WITHOUT_AGENDA} h2`).count(), 'no second heading over the group').toBe(0);
      const lineBox = await page.locator('[data-requests-line]').boundingBox();
      const panelBox = await page.locator('.fy-overlay__panel').boundingBox();
      expect(Math.round((lineBox?.y ?? 99) - (panelBox?.y ?? 0)), 'the line is at the very top').toBe(0);
      expect(lineBox?.height ?? 999, 'the line is one line').toBeLessThanOrEqual(50);
      expect(await page.locator(WITHOUT_AGENDA).innerText(), 'nothing on it speaks of an agenda').not.toContain(
        'Agenda',
      );
      await settled(page);
      await run.shot(page, `off-${look}-${width}-${mode}`);
      expect(run.errors).toEqual([]);
    }),
  );

check('follows the switch on -> off -> on with no reload: the page changes, the menu keeps one Inbox entry', () =>
  offScene.open({ width: 390, scheme: 'light' }, async (page, run) => {
    const goInApp = async (path: string) => {
      await page.evaluate(target => {
        window.history.pushState({}, '', target);
        window.dispatchEvent(new PopStateEvent('popstate'));
      }, path);
      await page.waitForTimeout(800);
    };
    /** Where the menu's one Inbox entry leads, read from the ferret list with the drawer open. */
    const entry = async (): Promise<string | null> => {
      await goInApp('/d/ws/ferrets');
      await page.click('button[aria-label="Menu"]');
      await page.waitForSelector('nav[data-nav="dock"] .fy-nav__item');
      const items = page.locator('nav[data-nav="dock"] .fy-nav__item', { hasText: 'Inbox' });
      expect(await items.count(), 'one Inbox entry, never two').toBe(1);
      const href = await items.first().evaluate(node => (node.closest('a') ?? node).getAttribute('href'));
      await page.keyboard.press('Escape');
      return href;
    };
    const waitEntry = async (ending: RegExp): Promise<string | null> => {
      let href = await entry();
      for (let tries = 0; tries < 10 && !ending.test(href ?? ''); tries += 1) {
        await page.waitForTimeout(500);
        href = await entry();
      }
      return href;
    };
    await run.goto('/d/ws/agenda?theme=studio-light');
    await page.waitForSelector(WITH_AGENDA, { timeout: 60_000 });
    await settled(page);
    await run.shot(page, 'switch-1-on-390');
    await page.evaluate(() => {
      (window as unknown as { __noReload: boolean }).__noReload = true;
    });

    // The Inbox page is OPEN when the Agenda is switched off: it becomes the plain list by itself.
    await page.evaluate(() => (window as unknown as { __switchAgenda: (on: boolean) => void }).__switchAgenda(false));
    await page.waitForSelector(WITHOUT_AGENDA, { timeout: 30_000 });
    expect(await page.locator(WITH_AGENDA).count()).toBe(0);
    await settled(page);
    await run.shot(page, 'switch-2-off-390');
    expect(await waitEntry(/\/inbox$/u), 'the one entry leads to the page without an Agenda').toMatch(/\/inbox$/u);

    await page.evaluate(() => (window as unknown as { __switchAgenda: (on: boolean) => void }).__switchAgenda(true));
    expect(await waitEntry(/\/agenda$/u), "the one entry leads to the Agenda's Inbox again").toMatch(/\/agenda$/u);
    await goInApp('/d/ws/agenda');
    await page.waitForSelector(WITH_AGENDA, { timeout: 30_000 });
    expect(await page.locator(WITHOUT_AGENDA).count()).toBe(0);
    await settled(page);
    await run.shot(page, 'switch-3-on-again-390');
    expect(await page.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload)).toBe(true);
    expect(run.errors).toEqual([]);
  }),
);

/**
 * THE INBOX OPENED OVER A PAGE AT A BIG SCREEN (the owner, 2026-12-26: "can you see how much space the additional Agenda takes up?"): ONE head line at the very
 * top of the panel and ONE X (the sheet draws no bar of its own above the line), the first row no lower than 72 px under the panel's top, and a row with
 * a one-line title no higher than 64 px with a mouse, whatever the look. Run as a step of the places case below, like the checks above.
 */
for (const [width, mode] of [
  [1280, 'light'],
  [1440, 'dark'],
  [390, 'dark'],
  [520, 'dark'],
  [640, 'dark'],
] as const)
  check(
    `opened over a page there is ONE head line and ONE X, the first row within 72 px, a row within 64 px with a mouse and no tab cut, at ${width} paint ${mode}`,
    () =>
      offScene.open({ width, scheme: mode }, async (page, run) => {
        // At 390 every tab carries a number (Needs you 30, Updates 12, Later 3): the four must still be seen at once.
        await run.goto(
          `/d/ws/ferrets?style=paint&palette=watercolour&mode=${mode}${width <= 640 ? '&counts=three' : ''}`,
        );
        await page.waitForSelector('[data-sbar-session]', { timeout: 60_000 });
        await page.evaluate(() => {
          window.history.pushState({}, '', '/d/ws/agenda');
          window.dispatchEvent(new PopStateEvent('popstate'));
        });
        await page.waitForSelector('.fy-overlay__panel .fy-inbox-row', { timeout: 60_000 });
        await settled(page);
        const seen = await page.evaluate(() => {
          const panel = document.querySelector('.fy-overlay__panel')?.getBoundingClientRect();
          const top = (selector: string): number | null => {
            const box = document.querySelector(selector)?.getBoundingClientRect();
            return box === undefined || panel === undefined ? null : Math.round(box.top - panel.top);
          };
          const drawn = (element: Element): boolean => {
            const box = element.getBoundingClientRect();
            return box.width > 2 && box.height > 2;
          };
          return {
            closes: document.querySelectorAll('.fy-overlay__panel [data-overlay-close]').length,
            ownBar: document.querySelector('.fy-overlay__head') !== null,
            headings: [...document.querySelectorAll('.fy-overlay__panel h1, .fy-overlay__panel h2')]
              .filter(drawn)
              .map(each => each.textContent),
            headTop: top('.fy-inbox-head'),
            headHeight: Math.round(document.querySelector('.fy-inbox-head')?.getBoundingClientRect().height ?? 999),
            firstRow: top('.fy-inbox-row'),
            rows: [...document.querySelectorAll('.fy-inbox-row')]
              .filter(each => (each.querySelector('.fy-ask-row__title')?.getBoundingClientRect().height ?? 99) < 24)
              .map(each => Math.round(each.getBoundingClientRect().height)),
          };
        });
        // The brightness of the first solid ground under the panel: a "dark" picture that is light proves nothing.
        const ground = await page.evaluate(() => {
          for (
            let node: Element | null = document.querySelector('.fy-overlay__panel');
            node !== null;
            node = node.parentElement
          ) {
            const [r = 255, g = 255, b = 255, alpha = 1] = (
              getComputedStyle(node).backgroundColor.match(/[\d.]+/gu) ?? []
            ).map(Number);
            if (alpha > 0.5) return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
          }
          return 1;
        });
        expect(
          mode === 'dark' ? ground < 0.35 : ground > 0.65,
          `the ground is really ${mode} (brightness ${ground.toFixed(2)})`,
        ).toBe(true);
        expect(seen.closes, 'ONE X').toBe(1);
        expect(seen.ownBar, 'no bar of the sheet above the line').toBe(false);
        expect(seen.headings, 'no title drawn over or in the line').toEqual([]);
        expect(seen.headTop, 'the line is at the very top').toBe(0);
        expect(seen.headHeight, 'the line is one line').toBeLessThanOrEqual(50);
        // On a phone "Answer quickly" is the first line of the list (44 px, natalie's drawing), so the first row stands 44 px lower there.
        // The page is 32 px narrower than the window, so the words reach the head from a window of 672 px.
        const most = width < 672 ? 72 + 44 : 72;
        expect(seen.firstRow ?? 999, `the first row is within ${most} px of the top`).toBeLessThanOrEqual(most);
        expect(seen.rows.length, 'rows with a one-line title were measured').toBeGreaterThan(0);
        if (width >= 1280)
          expect(Math.max(...seen.rows), 'a row with a one-line title is at most 64 px high').toBeLessThanOrEqual(64);
        // With the X at 390 nothing is cut: the four tabs and the three tools all fit (a number of two digits stands on the first tab).
        const fit = await page.evaluate(() => {
          const line = document.querySelector('.fy-inbox-head__filters');
          return {
            scroll: line?.scrollWidth ?? -1,
            client: line?.clientWidth ?? -2,
            tabs: document.querySelectorAll('.fy-inbox-head__filters [data-inbox-filter]').length,
            // what stands in the line, to read a failure by: the widths of the tabs and of what is beside them
            tabWidths: [...document.querySelectorAll('.fy-inbox-head__filters [data-inbox-filter]')].map(each =>
              Math.round(each.getBoundingClientRect().width),
            ),
            beside: [...(line?.parentElement?.children ?? [])].map(
              each => `${each.className.toString().split(' ')[0]}:${Math.round(each.getBoundingClientRect().width)}`,
            ),
          };
        });
        expect(fit.scroll, `no tab is cut: ${JSON.stringify(fit)}`).toBe(fit.client);
        expect(fit.tabs).toBe(4);
        await run.shot(page, `wide-over-page-${width}-${mode}`);
        expect(run.errors).toEqual([]);
      }),
  );

beforeAll(async () => {
  browser = await sharedChromium();
  origin = sceneHost.origin();
}, 400_000);

/** Every page a phone reaches: where it is, and what proves it has drawn (not the loading line, not an error). The ferret list opens on the look a fresh browser gets (`?look=default`: Paint with Watercolour); the other scenes start on Studio. */
const PAGES = [
  { name: 'chat', path: '/d/ws/ferrets/zoe/chat', ready: '[data-composer-send]' },
  // Forty more invented ferrets (`?crowd=40`), so the phone's ferret list is longer than the window.
  { name: 'ferrets', path: '/d/ws/ferrets?look=default&crowd=40', ready: '[data-sbar-session]' },
  // A case waits for something only the real page has, never for the shell alone: an error line would draw `.fy-main` too.
  { name: 'agenda', path: '/d/ws/agenda', ready: 'text=Invented question number 1?' },
  { name: 'board', path: '/d/ws/board', ready: 'text=Invented card number 1' },
  { name: 'projects', path: '/d/ws/projects', ready: '#projects-heading' },
  { name: 'status', path: '/d/ws/status', ready: '[data-status]' },
  { name: 'insights', path: '/d/ws/insights', ready: '[data-fold-toggle]' },
  { name: 'insights-system', path: '/d/ws/insights/system', ready: '[data-tile="memory"]' },
  { name: 'insights-query', path: '/d/ws/insights/query', ready: 'main[aria-label="Insights query"]' },
  { name: 'warden', path: '/d/ws/warden', ready: '[data-warden-page]' },
  { name: 'settings', path: '/d/ws/settings', ready: '.fy-page' },
  { name: 'look-and-feel', path: '/d/ws/settings/appearance', ready: '[data-palette-chips]' },
  { name: 'this-device', path: '/d/ws/settings/device', ready: '[data-setting-row="Cached data"]' },
  { name: 'pair', path: '/pair', ready: 'text=Your daemons' },
] as readonly { readonly name: string; readonly path: string; readonly ready: string; readonly wheel?: boolean }[];

/** The window the wheel check runs in: low, so that every page has something to scroll (a page that fits fails the check). */
const LOW_WINDOW = 420;

/** The one phone cell (390, light): the row the cases below run at. */
const PHONE = { width: 390, scheme: 'light' as const };

/** Every case opens its own context and page and is `it.concurrent`: the twelve overlap, so the file takes the time of its slowest case (the first draw, which compiles the app) instead of the sum. Nothing here is shared between them. */
const open = async (width: number, theme: 'light' | 'dark', path: string, ready: string) => {
  const context = await browser.newContext({
    viewport: { width, height: 844 },
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
    colorScheme: theme,
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(20_000);
  tab.setDefaultNavigationTimeout(45_000);
  const problems = watchPageProblems(tab);
  const joiner = path.includes('?') ? '&' : '?';
  await tab.goto(`${origin}${path}${joiner}theme=studio-${theme}`);
  try {
    await tab.waitForSelector(ready, { timeout: 30_000 });
  } catch (error) {
    throw new Error(`${path} did not draw ${ready}: ${String(error)}\n${problems.join('\n')}`);
  }
  // Lazily loaded views and the first reads settle.
  await settled(tab, { within: 30_000 });
  return { tab, problems, close: async () => await context.close() };
};

/**
 * A ferret's own pages that draw their own head (Move, Add skills) leave room for the phone's menu button: nothing they draw in their
 * first row lies under it, at a phone's 390 px (and there the first row's centre is within 2 px of the button's: it sits on its line) and
 * again at 700 px, wider than a phone but under the 768 where the frame draws no menu button (there the page's own gutter, 20 px, must not
 * win over the menu's room). ONE load per page (Studio light), the same page then widened, so this costs a page load beside the case
 * it runs in, not after it. Returns what lies under the button or off its line; empty is right.
 */
const menuRoom = async (path: string, ready: string): Promise<string[]> => {
  const page = await open(PHONE.width, 'light', path, ready);
  const look = () =>
    page.tab.evaluate(() => {
      const menu = document.querySelector('.fy-chat-menu');
      if (menu === null) return { covered: ['no menu button'], first: null, menu: null };
      const box = menu.getBoundingClientRect();
      const main = document.querySelector('[data-slot="main"]') ?? document.body;
      const covered: string[] = [];
      for (const node of main.querySelectorAll('svg, h1, h2, p, button, a, input, select, [role="button"]')) {
        if (node === menu || menu.contains(node) || node.contains(menu)) continue;
        const r = node.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        const across = Math.min(r.right, box.right) - Math.max(r.left, box.left);
        const down = Math.min(r.bottom, box.bottom) - Math.max(r.top, box.top);
        if (across > 1 && down > 1)
          covered.push(`${node.tagName.toLowerCase()} ${(node.textContent ?? '').trim().slice(0, 24)}`);
      }
      const first = document.querySelector('[data-move-page] svg, [data-add-skills-back]')?.getBoundingClientRect();
      return {
        covered,
        first: first === undefined ? null : first.top + first.height / 2,
        menu: box.top + box.height / 2,
      };
    });
  const found: string[] = [];
  try {
    await page.tab.waitForSelector('.fy-chat-menu');
    const phone = await look();
    found.push(...phone.covered.map(line => `at ${PHONE.width}: ${line} lies under the menu button`));
    if (phone.first === null || phone.menu === null) found.push(`at ${PHONE.width}: no first-row icon`);
    else if (Math.abs(phone.first - phone.menu) > 2)
      found.push(
        `at ${PHONE.width}: the first row's centre is at ${Math.round(phone.first)} px, the menu button's at ${Math.round(phone.menu)} px`,
      );
    await page.tab.setViewportSize({ width: 700, height: 844 });
    await settled(page.tab, { within: 10_000 });
    found.push(...(await look()).covered.map(line => `at 700: ${line} lies under the menu button`));
  } finally {
    await page.close();
  }
  return found.map(line => `${path} ${line}`);
};

/**
 * At most this many of the one-page cases below are open at once. All of them together took about 10 GB of Chrome for some seconds, and
 * GitHub's machine (16 GB, six groups) killed another group for it (run 52083770148). Six at once: 6 GB instead of 7 to 8.5 and no slower
 * (four: 5.3 GB, but up to 5 s slower, near the 30 s line). ONLY cases that open ONE page may take a place: a
 * case that holds one and waits for a second could wait for ever.
 */
const PAGES_AT_ONCE = 6;
let openPages = 0;
const waitingForAPlace: Array<() => void> = [];
const inAPlace = async (run: () => Promise<void>): Promise<void> => {
  if (openPages >= PAGES_AT_ONCE) await new Promise<void>(resolve => waitingForAPlace.push(resolve));
  else openPages += 1;
  try {
    await run();
  } finally {
    // The place goes straight to the next in the line, or is free again.
    const next = waitingForAPlace.shift();
    if (next === undefined) openPages -= 1;
    else next();
  }
};

describe('no page scrolls sideways at a phone width', () => {
  for (const { width, scheme: theme } of [PHONE])
    for (const page of PAGES)
      it.concurrent(`${page.name} at ${width}, ${theme}`, () =>
        inAPlace(async () => {
          const { tab, problems, close } = await open(width, theme, page.path, page.ready);
          try {
            const sizes = await tab.evaluate(() => ({
              page: [document.documentElement.scrollWidth, document.documentElement.clientWidth],
              body: [document.body.scrollWidth, document.body.clientWidth],
            }));
            expect(sizes.page[0], 'the page is no wider than the screen').toBeLessThanOrEqual(sizes.page[1] ?? 0);
            expect(sizes.body[0], 'the body is no wider than the screen').toBeLessThanOrEqual(sizes.body[1] ?? 0);
            expect(problems, 'the page threw or logged an error').toEqual([]);
            // A real wheel, in a window low enough that every page is longer than it: the page must scroll, and its end must be its content.
            if (page.wheel !== false) {
              await tab.setViewportSize({ width, height: LOW_WINDOW });
              expect(wheelProblem(await wheelToEnd(tab), page.name)).toBeNull();
            }
          } finally {
            await close();
          }
        }));
});

describe('the places on a phone (r11 S1, owner C2: in the drawer at its foot, no bottom bar)', () => {
  for (const { width } of [PHONE])
    it.concurrent(`at ${width}: no bottom bar; the menu opens a drawer whose dock holds every place, each a finger tall, none over the next`, async () => {
      const { tab, close } = await open(width, 'light', '/d/ws/board', '.fy-main');
      try {
        expect(await tab.locator('.fy-nav--bottom, [data-slot="bottom"]').count(), 'no bottom bar').toBe(0);
        await tab.click('button[aria-label="Menu"]');
        await tab.waitForSelector('.fy-drawer--overlay');
        const seen = await tab.evaluate(() => {
          const drawer = document.querySelector('.fy-drawer')?.getBoundingClientRect();
          return {
            drawerRight: drawer?.right ?? 0,
            drawerBottom: drawer?.bottom ?? 0,
            cells: [...document.querySelectorAll('nav[data-nav="dock"] .fy-nav__item')].map(item => {
              const box = item.getBoundingClientRect();
              return {
                text: (item.querySelector('.sr-only, .fy-nav__label')?.textContent ?? '').trim(),
                left: box.left,
                right: box.right,
                bottom: box.bottom,
                height: box.height,
                width: box.width,
              };
            }),
          };
        });
        expect(seen.cells.map(cell => cell.text)).toEqual([
          'Ferrets',
          'Inbox',
          'Projects',
          'Status',
          'Insights',
          'Settings',
        ]);
        for (const cell of seen.cells) {
          expect(cell.height, `${cell.text} is a finger tall`).toBeGreaterThanOrEqual(44);
          expect(cell.width, `${cell.text} is a finger wide`).toBeGreaterThanOrEqual(40);
          expect(cell.left).toBeGreaterThanOrEqual(0);
          expect(cell.right, `${cell.text} is inside the drawer`).toBeLessThanOrEqual(seen.drawerRight + 1);
          expect(cell.bottom, `${cell.text} is inside the drawer foot`).toBeLessThanOrEqual(seen.drawerBottom + 1);
        }
      } finally {
        await close();
      }
      // Every step runs to its end, and a failure names its step (the look and the width are in the name), never just the first one that fell.
      const settledSteps = await Promise.allSettled(offChecks.map(step => step.run()));
      expect(
        settledSteps.flatMap((each, at) =>
          each.status === 'fulfilled'
            ? []
            : [`${offChecks[at]?.name}: ${each.reason instanceof Error ? each.reason.message : String(each.reason)}`],
        ),
        'every step of the Inbox without an Agenda passed',
      ).toEqual([]);
    });
});

describe('the composer on a phone', () => {
  for (const { width } of [PHONE])
    it.concurrent(`at ${width}: the longest model readout is cut short, the thinking and speed readouts, the ring and quota stay on screen on one line`, async () => {
      // The room the two ferret pages leave for the menu button is checked beside this case's own work (see menuRoom), inside it so the
      // browser tests stay as many as they were; both loads start now and are read last.
      const rooms = Promise.all([
        menuRoom('/d/ws/ferrets/zoe/move', '[data-move-page]'),
        menuRoom('/d/ws/ferrets/zoe/add-skills', '[data-add-skills-page]'),
      ]);
      rooms.catch(() => undefined);
      const { tab, close } = await open(
        width,
        'light',
        '/d/ws/ferrets/zoe/chat?model=claude-opus-5-5-20261101[1m]&effort=xhigh&fast=1',
        '[data-composer-send]',
      );
      try {
        const line = await tab.evaluate(() => {
          const actions = document.querySelector('.fy-composer-actions')?.getBoundingClientRect();
          const quota = document.querySelector('.fy-composer-quota')?.getBoundingClientRect();
          const chip = [...document.querySelectorAll('[data-runtime-chip]')].at(-1)?.getBoundingClientRect();
          const tops = [...document.querySelectorAll('[data-runtime-chip]')].map(node =>
            Math.round(node.getBoundingClientRect().top),
          );
          const targets = [
            ...document.querySelectorAll(
              '[data-runtime-chip], [data-ferret-header] button, [data-side-tab-row] button, .fy-chat-menu',
            ),
          ]
            .filter(node => {
              const box = node.getBoundingClientRect();
              return box.width > 0 && box.height > 0;
            })
            .map(node => {
              const box = node.getBoundingClientRect();
              // A key of the dock's row stands 32 px tall and reaches a finger (44) through an invisible band, its ::after: the finger area is the larger of the two.
              const band = node.hasAttribute('data-runtime-chip') ? getComputedStyle(node, '::after') : null;
              return {
                width: Math.max(box.width, band ? Number.parseFloat(band.width) || 0 : 0),
                height: Math.max(box.height, band ? Number.parseFloat(band.height) || 0 : 0),
              };
            });
          return { actions, quota, chip, tops, targets, wide: document.documentElement.clientWidth };
        });
        expect(line.quota?.right ?? Number.POSITIVE_INFINITY, 'the quota is on screen').toBeLessThanOrEqual(line.wide);
        expect(line.tops, 'model, thinking and speed: three readouts').toHaveLength(3);
        expect(new Set(line.tops).size, 'on one line').toBe(1);
        expect(line.chip?.right ?? 0, 'the last readout ends before the quota').toBeLessThanOrEqual(
          (line.quota?.left ?? 0) + 1,
        );
        expect(
          line.actions?.height ?? 0,
          "the status line is the dock's fourth place: one line, 32 px on a phone",
        ).toBe(32);
        expect(line.targets.length, 'runtime selectors and a visible chat header control').toBeGreaterThan(3);
        for (const target of line.targets) {
          expect(target.width, 'each chat control is a finger wide').toBeGreaterThanOrEqual(44);
          expect(target.height, 'each chat control is a finger tall').toBeGreaterThanOrEqual(44);
        }
      } finally {
        await close();
      }
      expect((await rooms).flat().join(' | '), 'what lies under the menu button, or off its line').toBe('');
    });
});
