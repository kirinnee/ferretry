/**
 * THROWAWAY (never merged): ROUND 9, PART 5 "Every minute, every token, every dollar.", in PAINT.
 *
 * THE REAL APP (the real `App` over the real generated surfaces, served as the app's own test support serves it) over the story's fake
 * machine (`packages/app/tests/integration/fixtures/zz-p5-scene.tsx`). The app wears Paint by itself from `?style=paint&palette=watercolour&mode=…`.
 *
 *   p5-plans-lap-<mode>   Insights from its top: "What is left" of each plan          860 wide, at most 620 tall
 *   p5-cost-lap-<mode>    Insights at its figures and "By model" (cost per model)    860 wide, at most 620 tall
 *   p5-runs-lap-<mode>    Insights at "Commands" (what ran, what failed)             860 wide, at most 620 tall
 *   p5-time-lap-<mode>    Kai's Time panel, EXPANDED over the ferret row              960 x at most 620 (240 + 720: below that the app
 *                                                                             stacks the panel under the chat in a 285 px strip)
 *   p5-<name>-ph-<mode>   the same state on a phone: 340 css wide, at most 420 css tall, whole rows
 *   x-p5-…                spares: the Time window at 860 (stacked, as the app draws it), tall laptop pages, whole phone screens
 *   prev-light-… / prev-dark-…   the same picture flattened over the page's light / dark colour, only to LOOK at
 *
 * THE LIST: the story's six ferrets and older ones of the same two projects (login, website), as many as the window's list box holds
 * whole (`?rows=`), so no row is cut and no empty band is left under the last one.
 * THE CLOCK is fixed at 15:12 UTC on the story's day (Thursday Oct 29), so every "refills in", every day of Insights and every "ago"
 * is that day.
 *
 * Every picture is WebP with ALPHA outside its 14 css px rounded corners, no ground, no shadow around it. Proof lines go to
 * `<FY_TRIAL_DIR>/measure.txt`. `FY_SITE_ONLY=plans,cost,runs,time` narrows a run.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { appendFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { settled, sharedChromium } from '@ferretry/app/testing/browser';
import {
  buildScene,
  lookReport,
  paintContext,
  type Built,
  type Mode,
  type PaintServer,
  startPaintServer,
} from './zz-paint-kit.ts';

const packageRoot = import.meta.dir;
const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
const NOTES = join(OUT, 'measure.txt');
const note = (line: string): void => {
  try {
    appendFileSync(NOTES, `${line}\n`);
  } catch {
    // the picture is still made
  }
};

const ONLY = (process.env.FY_SITE_ONLY ?? '')
  .split(',')
  .map(part => part.trim())
  .filter(part => part !== '');
const want = (name: string): boolean => ONLY.length === 0 || ONLY.includes(name);
/** The word "ph" in FY_SITE_ONLY (for example `plans,cost,runs,time,ph`) shoots only the phone files. */
const PHONE_ONLY = ONLY.includes('ph');

const SCENE = resolve(packageRoot, '../../../../../app/tests/integration/fixtures/zz-p5-scene.tsx');
const PACK = resolve(packageRoot, '../../../../../app/src/theme/packs/style/paint');
const CSS = 'html,body{margin:0}body{padding:0}';

/** The landing page rounds a window picture at 14 css px (`stage.css`: `.winw img { border-radius: 14px }`) and adds the shadow itself. */
const RADIUS = 14;
/** The frame's window width. */
const LAP_W = 860;
/** THE TIME WINDOW: the list (240) and a ferret row of 720, the least at which the app puts a side panel BESIDE the chat and offers Expand. */
const TIME_W = 960;
const LAP_MAX = 620;
const LAP_MIN = 400;
const PH_W = 340;
const PH_H = 740;
const PH_MAX = 420;
const PH_MIN = 150;
/** The Commands picture may be this tall on a phone, so that at least two whole rows of the table show under its head. */
const PH_RUNS = 450;
/** The most ferrets the list box of a 620 px window holds whole (two headings and fourteen rows). */
const ROWS_MAX = 14;
const ROWS_MIN = 6;
const GROUND: Readonly<Record<Mode, string>> = { light: '#faf5ec', dark: '#14152c' };
/** The page's clock on the story's day: Thursday Oct 29 2026, 15:12 UTC. */
const STORY_NOW = '2026-10-29T15:12:00.000Z';
/** The owner's word for the head of a chat: "Your turn" only. TODAY'S APP DRAWS STOP beside it on a laptop for every running ferret. */
const NO_STOP = '[data-ferret-stop]{visibility:hidden !important}';

type Name = 'plans' | 'cost' | 'runs' | 'time';
const NAMES: readonly Name[] = ['plans', 'cost', 'runs', 'time'];

interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}
interface Clip {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

let browser: Browser;
let directory = '';
let server: PaintServer | undefined;
let built: Built | undefined;
let failure = '';

beforeAll(async () => {
  browser = await sharedChromium();
  await mkdir(OUT, { recursive: true });
  directory = await mkdtemp(join(tmpdir(), 'ferretry-site-p5-'));
  try {
    built = await buildScene(packageRoot, join(directory, 'p5'), SCENE);
    note(`BUILT p5: ${SCENE}`);
  } catch (error) {
    failure = String(error);
    note(`BUILD FAILED p5: ${String(error).slice(0, 2400)}`);
  }
  if (built !== undefined)
    server = startPaintServer({ built: [built], pages: { [SCENE]: { css: CSS } }, packFolder: PACK, note });
}, 600_000);

afterAll(async () => {
  if (server !== undefined) note(`SERVED ${server.served()}`);
  server?.stop();
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const block = async (context: BrowserContext, origin: string): Promise<void> => {
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
};

interface Place {
  readonly path: string;
  readonly ready: string;
}
const INSIGHTS: Place = { path: '/d/ws/insights', ready: '[data-analytics-figure="Equivalent API cost"]' };
const STATUS: Place = { path: '/d/ws/status', ready: '[data-status-total]' };
const CHAT: Place = { path: '/d/ws/ferrets/kai/chat', ready: '[data-composer-send]' };
const PLACE: Readonly<Record<Name, Place>> = { plans: STATUS, cost: INSIGHTS, runs: INSIGHTS, time: CHAT };
/** Where the cut of each page is looked for: the part that scrolls (or the panel the window's foot may cut). */
const ROOT: Readonly<Record<Name, string>> = {
  plans: '[data-screen="status"]',
  cost: 'main[aria-label="Global insights"]',
  runs: 'main[aria-label="Global insights"]',
  time: '[data-ferret-side]',
};
const ROOT_PHONE: Readonly<Record<Name, string>> = {
  plans: '[data-screen="status"]',
  cost: 'main[aria-label="Global insights"]',
  runs: 'main[aria-label="Global insights"]',
  time: '[data-time-panel]',
};

/** Opens one of the story's pages wearing Paint, the clock fixed on the story's day, the list on "All" (a click), and waits until it is still. */
const openApp = async (
  context: BrowserContext,
  origin: string,
  mode: Mode,
  place: Place,
  rows: number,
  phone: boolean,
): Promise<{ readonly page: Page; readonly errors: string[] }> => {
  const errors: string[] = [];
  const page = await context.newPage();
  await page.clock
    .setFixedTime(new Date(STORY_NOW))
    .catch((error: unknown) => note(`CLOCK: not fixed: ${String(error).slice(0, 160)}`));
  page.on('pageerror', error => errors.push(String(error)));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  const query = new URLSearchParams({
    e: SCENE,
    theme: `watercolour-${mode}`,
    style: 'paint',
    palette: 'watercolour',
    mode,
    rows: String(rows),
  });
  await page.goto(`${origin}${place.path}?${query}`);
  try {
    await page.waitForSelector(place.ready, { timeout: 150_000 });
  } catch (error) {
    note(`READY ${place.path} ${mode}: "${place.ready}" did not appear: ${String(error).slice(0, 300)}`);
  }
  try {
    await settled(page, { within: 30_000 });
  } catch (error) {
    note(`SETTLE ${place.path} ${mode}: ${String(error).slice(0, 240)}`);
    await page.waitForTimeout(1500);
  }
  if (!phone) {
    // The list opens on Mine by default, which hides the agent: the test taps "All", as a person does.
    const all = page.locator('.fy-drawer [data-sbar-filter="all"]');
    const found = await all.count();
    if (found > 0) {
      await all.first().click();
      await page.waitForTimeout(800);
    }
  }
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(900);
  return { page, errors };
};

/** Brings one element to the top of the part of the page that scrolls, as a person scrolls to it. */
const bring = (page: Page, selector: string): Promise<string> =>
  page.evaluate((selector: string) => {
    const el = document.querySelector(selector);
    if (el === null) return 'no element';
    let scroller: HTMLElement | null = el.parentElement;
    while (scroller !== null && scroller !== document.body) {
      const { overflowY } = getComputedStyle(scroller);
      if ((overflowY === 'auto' || overflowY === 'scroll') && scroller.scrollHeight > scroller.clientHeight + 2) break;
      scroller = scroller.parentElement;
    }
    if (scroller === null || scroller === document.body) return 'no scroller';
    const top = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    scroller.scrollTo({ top: scroller.scrollTop + top - 8, behavior: 'instant' });
    return `scrolled by ${top.toFixed(0)} in ${scroller.tagName.toLowerCase()}.${scroller.className.toString().split(' ')[0] ?? ''}`;
  }, selector);

/** Opens or closes one fold with its own toggle, as a reader does. The page itself is clicked where the toggle stands: nothing is scrolled to it. */
const setFold = async (page: Page, id: string, open: boolean): Promise<string> => {
  const toggle = page.locator(`[data-fold="${id}"] [data-fold-toggle]`).first();
  const found = await toggle.count();
  if (found === 0) return `fold ${id}: no toggle on the page`;
  const before = (await toggle.getAttribute('aria-expanded')) === 'true';
  if (before !== open) {
    await toggle.evaluate((element: HTMLElement) => element.click());
    await page.waitForTimeout(1100);
  }
  const after = ((await toggle.getAttribute('aria-expanded')) === 'true') === open;
  return `fold ${id}: was ${before ? 'open' : 'closed'}, now ${open ? 'open' : 'closed'}${after ? '' : ' (NOT as asked)'}`;
};

/** Opens Kai's Time from the side row's "+", as a person does; on a laptop the panel is then EXPANDED over the row with the row's own button. */
const openTime = async (page: Page, phone: boolean): Promise<string[]> => {
  const said: string[] = [];
  await page.addStyleTag({ content: NO_STOP });
  if (!phone) {
    const toggle = page.locator('[data-side-toggle]');
    const found = await toggle.count();
    if (found > 0 && (await toggle.first().getAttribute('aria-expanded')) !== 'true') {
      await toggle.first().click();
      await page.waitForTimeout(700);
    }
    said.push(`side toggle found ${found}`);
  }
  const plus = page.locator('[data-phone-new-tab]').first();
  const plusFound = await plus.count();
  said.push(`plus found ${plusFound}`);
  let item = page.locator('[role="menuitem"]').filter({ hasText: /^\s*Time\b/iu }).first();
  if (plusFound > 0) {
    await plus.click();
    await page.waitForTimeout(600);
  }
  let items = await page.locator('[role="menuitem"]').count();
  if ((await item.count()) === 0) {
    // The ferret's own Actions menu has "Open Time" too.
    const actions = page.getByRole('button', { name: /Options|Actions/u }).first();
    if ((await actions.count()) > 0) {
      await actions.click();
      await page.waitForTimeout(600);
    }
    item = page.getByRole('menuitem', { name: /Open Time/iu }).first();
    items = await page.locator('[role="menuitem"]').count();
  }
  said.push(`menu items ${items}; Time item found ${await item.count()}`);
  if ((await item.count()) > 0) {
    await item.click();
  }
  const panel = await page.waitForSelector('[data-time-panel] [data-time-say]', { timeout: 40_000 }).then(
    () => 'the sentence is drawn',
    (error: unknown) => `NO SENTENCE: ${String(error).slice(0, 200)}`,
  );
  said.push(panel);
  said.push(await setFold(page, 'where', true));
  // On a phone the controls above the sentence take the whole first screen: the panel is scrolled to its sentence, as a person scrolls down.
  if (phone) said.push(await bring(page, '[data-time-panel] [data-time-say]'));
  if (!phone) {
    const expand = page.locator('[data-side-expand]');
    const found = await expand.count();
    if (found > 0) {
      if ((await expand.first().getAttribute('data-side-expand')) === 'off') {
        await expand.first().click();
        await page.waitForTimeout(900);
      }
      said.push(`expand button found ${found}, now ${await expand.first().getAttribute('data-side-expand')}`);
    } else said.push('NO expand button (the row is under 720 px wide)');
  }
  await page.waitForTimeout(600);
  return said;
};

/** Puts one scene in the state its picture shows: the folds first, then the scroll, so the page stands where the picture needs it. */
const prepare = async (page: Page, name: Name, phone: boolean): Promise<void> => {
  if (name === 'plans') {
    // The top of Insights: what is left stands first, every fold as the app leaves it.
    note(
      `PREPARE plans: ${await bring(page, '[data-status-total]')}`,
    );
    await page.waitForTimeout(700);
    return;
  }
  if (name === 'cost') {
    // The measure ("Cost"), "Over time" closed (its one line says the whole cost), then "By model" open.
    note(
      `PREPARE cost: ${await setFold(page, 'split-model', true)}; ${await setFold(page, 'over-time', false)}; ${await bring(page, '[data-fold="split-model"]')}`,
    );
    await page.waitForTimeout(700);
    return;
  }
  if (name === 'runs') {
    note(`PREPARE runs: ${await setFold(page, 'commands', true)}; ${await bring(page, '[data-fold="commands"]')}`);
    await page.waitForTimeout(700);
    return;
  }
  note(`PREPARE time: ${(await openTime(page, phone)).join(' | ')}`);
};

interface ListGeometry {
  readonly listTop: number;
  readonly listH: number;
  readonly rowH: number;
  readonly headsH: number;
  readonly rows: number;
  readonly titles: readonly string[];
  readonly marks: readonly string[];
  readonly cut: number;
  readonly blank: number;
  readonly badge: string;
  readonly segments: string;
  readonly drawer: string;
}

const listGeometry = (page: Page): Promise<ListGeometry> =>
  page.evaluate(() => {
    const flat = (words: string): string => words.replace(/\s+/gu, ' ').trim();
    const box = document.querySelector('.fy-sbar__list');
    const r = box?.getBoundingClientRect() ?? null;
    const rows = [...document.querySelectorAll('.fy-sbar__list [data-sbar-row]')] as HTMLElement[];
    const heads = [...document.querySelectorAll('.fy-sbar__list .fy-sbar__project')] as HTMLElement[];
    let lowest = 0;
    let cut = 0;
    const titles: string[] = [];
    const marks: string[] = [];
    for (const li of rows) {
      const b = li.getBoundingClientRect();
      if (r !== null && (b.bottom > r.bottom + 0.5 || b.top < r.top - 0.5)) cut += 1;
      lowest = Math.max(lowest, b.bottom);
      titles.push(
        `${flat(li.querySelector('.fy-sbar__name')?.textContent ?? '').slice(0, 34)}${li.querySelector('[aria-current="page"]') === null ? '' : ' [selected]'}`,
      );
      marks.push(li.querySelector('[role="img"]')?.getAttribute('title') ?? '');
    }
    return {
      listTop: r?.top ?? 0,
      listH: r?.height ?? 0,
      rowH: rows[0]?.getBoundingClientRect().height ?? 0,
      headsH: heads.reduce((sum, head) => sum + head.getBoundingClientRect().height, 0),
      rows: rows.length,
      titles,
      marks,
      cut,
      blank: r === null ? -1 : r.bottom - lowest,
      badge: flat((document.querySelector('.fy-nav__badge > span[aria-hidden="true"]') as HTMLElement | null)?.textContent ?? 'none'),
      segments: [...document.querySelectorAll('.fy-sbar__seg')]
        .map(b => `${flat(b.textContent ?? '')}${b.getAttribute('aria-pressed') === 'true' ? '*' : ''}`)
        .join(' | '),
      drawer: document.querySelector('.fy-drawer')?.className ?? '',
    };
  });

/** How many ferrets the list box of a window `height` css tall holds whole, from its geometry in a window `atHeight` tall. */
const rowsFor = (g: ListGeometry, atHeight: number, height: number): number => {
  const listH = g.listH + (height - atHeight);
  const fit = Math.floor((listH - g.headsH) / g.rowH + 1e-6);
  return Math.max(ROWS_MIN, Math.min(ROWS_MAX, fit));
};

/**
 * The lowest clean line of a page between `min` and `max`: one that cuts no text line, no drawn box and no picture of the part named
 * by `root`. `max` itself when it is clean; else the bottom edge of a whole row; else `max`, said so.
 */
const cleanBottom = (
  page: Page,
  min: number,
  max: number,
  root: string,
  shift: boolean,
): Promise<{ readonly y: number; readonly why: string; readonly at: string }> =>
  page.evaluate(
    ({ min, max, root, shift }: { readonly min: number; readonly max: number; readonly root: string; readonly shift: boolean }) => {
      const scope = document.querySelector(root);
      if (scope === null) return { y: max, why: `NO ROOT ${root}`, at: '' };
      // The part that scrolls ends above the window's foot by a fixed gap (the app's own inset) and clips what lies below its end: a window H tall
      // therefore cuts the page at H - gap. The search is made on that line, and the window is that line plus the gap (laptop windows only).
      let clipBottom = window.innerHeight;
      if (shift)
        for (let node: Element | null = scope; node !== null && node !== document.body && node !== document.documentElement; node = node.parentElement) {
          const { overflowY } = getComputedStyle(node);
          const box = node.getBoundingClientRect();
          if ((overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'hidden' || overflowY === 'clip') && box.height > 100) {
            clipBottom = box.bottom;
            break;
          }
        }
      const gap = Math.max(0, window.innerHeight - clipBottom);
      const lo = min - gap;
      const hi = max - gap;
      const alpha = (colour: string): number => {
        const match = /rgba?\(([^)]+)\)/u.exec(colour);
        if (match === null) return colour === 'transparent' ? 0 : 1;
        const parts = (match[1] ?? '').split(/[ ,/]+/u).filter(part => part !== '');
        return parts.length >= 4 ? Number.parseFloat(parts[3] ?? '1') : 1;
      };
      interface R {
        readonly top: number;
        readonly bottom: number;
        readonly what: string;
      }
      const obstacles: R[] = [];
      const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const words = (node.textContent ?? '').replace(/\s+/gu, ' ').trim();
        if (words === '') continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const rect of range.getClientRects())
          if (rect.height > 0.5 && rect.width > 0.5 && rect.bottom > lo && rect.top < hi + 80)
            obstacles.push({ top: rect.top, bottom: rect.bottom, what: `text "${words.slice(0, 26)}"` });
      }
      for (const el of [scope, ...scope.querySelectorAll('*')] as HTMLElement[]) {
        const r = el.getBoundingClientRect();
        if (r.height < 0.5 || r.width < 0.5) continue;
        if (r.bottom <= lo || r.top >= hi + 80) continue;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const side = (width: string, colour: string): boolean => Number.parseFloat(width) > 0 && alpha(colour) > 0.01;
        const tag = el.tagName.toLowerCase();
        // A tall part of the page that has only a hairline above (or under) it is not a box: its own rows are cut between, never through.
        const hairlineOnly =
          (side(cs.borderTopWidth, cs.borderTopColor) || side(cs.borderBottomWidth, cs.borderBottomColor)) &&
          alpha(cs.backgroundColor) <= 0.01 &&
          cs.backgroundImage === 'none' &&
          cs.boxShadow === 'none' &&
          !side(cs.borderLeftWidth, cs.borderLeftColor) &&
          !side(cs.borderRightWidth, cs.borderRightColor);
        if (hairlineOnly && r.height > 56) continue;
        // On a phone the crop may fall inside a card, between two text lines: a tall box is a container, not a row (text lines, small boxes and pictures still count).
        if (!shift && r.height > 60 && tag !== 'svg' && tag !== 'img' && tag !== 'canvas') continue;
        if (
          el !== scope &&
          (alpha(cs.backgroundColor) > 0.01 ||
            cs.backgroundImage !== 'none' ||
            cs.boxShadow !== 'none' ||
            side(cs.borderTopWidth, cs.borderTopColor) ||
            side(cs.borderBottomWidth, cs.borderBottomColor) ||
            side(cs.borderLeftWidth, cs.borderLeftColor) ||
            side(cs.borderRightWidth, cs.borderRightColor) ||
            tag === 'svg' ||
            tag === 'img' ||
            tag === 'canvas' ||
            tag === 'hr' ||
            tag === 'input' ||
            tag === 'button')
        )
          obstacles.push({ top: r.top, bottom: r.bottom, what: `box ${tag}.${el.className.toString().slice(0, 30)}` });
      }
      const straddle = (y: number): R[] => obstacles.filter(one => one.top < y - 0.5 && one.bottom > y + 0.5);
      const at = (y: number): string => straddle(y).slice(0, 5).map(one => `${one.what} y${one.top.toFixed(0)}-${one.bottom.toFixed(0)}`).join(' | ') || 'nothing';
      const gapSaid = `the scroller ends ${gap.toFixed(1)} px above the window's foot`;
      if (straddle(hi).length === 0) return { y: max, why: 'the window bottom cuts nothing', at: gapSaid };
      const lines = [...new Set(obstacles.map(one => Math.ceil(one.bottom * 2) / 2))]
        .sort((a, b) => b - a)
        .filter(y => y > lo && y < hi);
      for (const y of lines)
        if (straddle(y).length === 0)
          return { y: Math.ceil(y + gap), why: 'the bottom edge of a whole row', at: `${lines.length} edges between ${min} and ${max}; ${gapSaid}` };
      return { y: max, why: `NOTHING CLEAN between ${min} and ${max}`, at: `at ${max}: ${at(hi)}; ${gapSaid}` };
    },
    { min, max, root, shift },
  );

/** Every word drawn inside a clip (hidden elements leave no words). */
const wordsIn = (page: Page, clip: Clip): Promise<string> =>
  page.evaluate(clip => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const parts: string[] = [];
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const el = node.parentElement;
      if (el === null || (node.textContent ?? '').trim() === '') continue;
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const r = range.getClientRects()[0];
      if (r === undefined || r.height === 0 || r.width === 0) continue;
      if (r.top < clip.y - 0.5 || r.bottom > clip.y + clip.height + 0.5 || r.right <= clip.x || r.left >= clip.x + clip.width) continue;
      parts.push((node.textContent ?? '').replace(/\s+/gu, ' '));
    }
    return parts.join(' ').replace(/\s+/gu, ' ').trim();
  }, clip);

const fontsOf = (page: Page, clip: Clip): Promise<string> =>
  page.evaluate(clip => {
    const texts: { size: number; words: string }[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const words = (node.textContent ?? '').replace(/\s+/gu, ' ').trim();
      const el = node.parentElement;
      if (words === '' || el === null) continue;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (cs.display === 'none' || cs.visibility === 'hidden' || r.width === 0 || r.height === 0) continue;
      if (r.bottom <= clip.y || r.top >= clip.y + clip.height || r.right <= clip.x || r.left >= clip.x + clip.width) continue;
      texts.push({ size: Number.parseFloat(cs.fontSize), words: words.slice(0, 30) });
    }
    const bySize = new Map<number, number>();
    for (const one of texts) bySize.set(one.size, (bySize.get(one.size) ?? 0) + 1);
    const sorted = [...texts].sort((a, b) => a.size - b.size);
    return `sizes ${[...bySize].sort((a, b) => a[0] - b[0]).map(([size, count]) => `${size} x${count}`).join(', ')}; smallest ${sorted.slice(0, 14).map(one => `${one.size} "${one.words}"`).join(' | ')}; largest ${sorted.slice(-3).map(one => `${one.size} "${one.words}"`).join(' | ')}`;
  }, clip);

/** Writes the PNG, then its WebP twin with ALPHA outside a rounded window (the radius in css px), and two flattened previews to look at. */
const shootWindow = async (context: BrowserContext, page: Page, file: string, clip: Clip): Promise<void> => {
  const png = await page.screenshot({ clip });
  await writeFile(join(OUT, `${file}.png`), png);
  const conv = await context.newPage();
  try {
    const out = await conv.evaluate(
      async (input: { data: string; r: number; light: string; dark: string }) => {
        const img = new Image();
        img.src = `data:image/png;base64,${input.data}`;
        await img.decode();
        const w = img.naturalWidth;
        const h = img.naturalHeight;
        const r = input.r;
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d');
        if (ctx === null) throw new Error('no canvas');
        ctx.drawImage(img, 0, 0);
        ctx.globalCompositeOperation = 'destination-in';
        ctx.beginPath();
        ctx.moveTo(r, 0);
        ctx.lineTo(w - r, 0);
        ctx.arcTo(w, 0, w, r, r);
        ctx.lineTo(w, h - r);
        ctx.arcTo(w, h, w - r, h, r);
        ctx.lineTo(r, h);
        ctx.arcTo(0, h, 0, h - r, r);
        ctx.lineTo(0, r);
        ctx.arcTo(0, 0, r, 0, r);
        ctx.closePath();
        ctx.fillStyle = '#000';
        ctx.fill();
        const a = (x: number, y: number): number => ctx.getImageData(x, y, 1, 1).data[3] as number;
        const flat = (colour: string): string => {
          const p = document.createElement('canvas');
          p.width = w;
          p.height = h;
          const x = p.getContext('2d');
          if (x === null) throw new Error('no canvas');
          x.fillStyle = colour;
          x.fillRect(0, 0, w, h);
          x.drawImage(c, 0, 0);
          return p.toDataURL('image/webp', 0.8).split(',')[1] as string;
        };
        return {
          webp: c.toDataURL('image/webp', 0.92).split(',')[1] as string,
          light: flat(input.light),
          dark: flat(input.dark),
          corner: a(0, 0),
          corner2: a(w - 1, h - 1),
          edge: a(0, Math.floor(h / 2)),
          middle: a(Math.floor(w / 2), Math.floor(h / 2)),
          w,
          h,
        };
      },
      { data: png.toString('base64'), r: RADIUS * 2, light: GROUND.light, dark: GROUND.dark },
    );
    await writeFile(join(OUT, `${file}.webp`), Buffer.from(out.webp, 'base64'));
    await writeFile(join(OUT, `prev-light-${file}.webp`), Buffer.from(out.light, 'base64'));
    await writeFile(join(OUT, `prev-dark-${file}.webp`), Buffer.from(out.dark, 'base64'));
    note(
      `SIZE ${file} css ${out.w / 2}x${out.h / 2} webp ${out.webp.length} B; ALPHA (0 to 255) corner ${out.corner}, corner far ${out.corner2}, left edge mid ${out.edge}, middle ${out.middle}; radius ${RADIUS} css px`,
    );
  } finally {
    await conv.close();
  }
};

const noteLook = async (page: Page, file: string, clip: Clip, errors: readonly string[]): Promise<void> => {
  const g = await listGeometry(page);
  note(
    `LIST ${file}: drawer "${g.drawer}"; segments "${g.segments}"; Inbox badge "${g.badge}"; list box ${g.listH.toFixed(1)} tall at y ${g.listTop.toFixed(1)}; ${g.rows} rows of ${g.rowH.toFixed(1)} px under ${g.headsH.toFixed(1)} px of headings; rows cut by the box ${g.cut}; blank under the last row ${g.blank.toFixed(1)} css px`,
  );
  note(`TITLES ${file}: ${g.titles.map((title, index) => `${title} (${g.marks[index] ?? ''})`).join(' | ')}`);
  const words = await wordsIn(page, clip);
  note(`WORDS ${file} (${words.length} letters): ${words.slice(0, 1500)}`);
  note(`JEV ${file}: ${/jev/iu.test(words) ? 'THE WORD JEV IS IN THE PICTURE' : 'no'}`);
  note(`FONTS ${file}: ${await fontsOf(page, clip)}`);
  const unanswered = await page.evaluate(() => JSON.stringify(((window as unknown as { __fakeRequests?: string[] }).__fakeRequests ?? []).slice(0, 16)));
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  note(
    `PAGE ${file}: window ${await page.evaluate(() => `${window.innerWidth}x${window.innerHeight}`)}; overflow-x ${overflow}; errors ${errors.length}${errors.length > 0 ? ` :: ${errors.slice(0, 4).join(' | ').slice(0, 700)}` : ''}; unanswered ${unanswered}; clock ${await page.evaluate(() => new Date().toISOString())}`,
  );
  note(`LOOK ${file}\n  ${await lookReport(page)}`);
};

/** A LAPTOP WINDOW: the scene prepared, then the window as tall as it can be (at most LAP_MAX) with every row whole; the list holds just as many ferrets as fit. */
const laptop = async (name: Name, mode: Mode): Promise<void> => {
  const origin = server?.origin ?? '';
  const width = name === 'time' ? TIME_W : LAP_W;
  const file = `p5-${name}-lap-${mode}`;
  // The plans window draws clock times ("Sun 9:00 AM" in en-US): the owner's 24-hour rule needs a 24-hour locale, so that window is shot in en-GB (same
  // options as the kit's paintContext, only the locale differs). The other windows draw no clock time and keep the kit's en-US.
  const context =
    name === 'plans'
      ? await browser.newContext({ viewport: { width, height: LAP_MAX }, colorScheme: mode, deviceScaleFactor: 2, locale: 'en-GB', timezoneId: 'UTC' })
      : await paintContext(browser, { mode, width, height: LAP_MAX, touch: false });
  const errors: string[] = [];
  try {
    await block(context, origin);
    let opened = await openApp(context, origin, mode, PLACE[name], ROWS_MAX, false);
    errors.push(...opened.errors);
    let page = opened.page;
    // A step that cannot be done is said in the notes: the picture is still taken, with the page as it is.
    await prepare(page, name, false).catch((error: unknown) => note(`PREPARE FAILED ${name} ${mode}: ${String(error).slice(0, 400)}`));
    const g0 = await listGeometry(page);
    const clean = await cleanBottom(page, name === 'plans' ? 380 : LAP_MIN, name === 'plans' ? 430 : LAP_MAX, ROOT[name], true);
    note(`CLEAN ${file} (window ${width}x${LAP_MAX}, ${ROWS_MAX} rows): bottom ${clean.y}: ${clean.why}; ${clean.at}`);
    let height = LAP_MAX;
    if (clean.y < LAP_MAX) {
      // A shorter window: the list box is shorter too, so it holds fewer rows (opened again with that many ferrets).
      height = Math.round(clean.y);
      const rows = rowsFor(g0, LAP_MAX, height);
      note(`REOPEN ${file}: window ${width}x${height}; the list box holds ${rows} ferrets (${g0.listH.toFixed(1)} - ${LAP_MAX - height} px, ${g0.headsH.toFixed(1)} px of headings, rows ${g0.rowH.toFixed(1)} px)`);
      await page.close();
      opened = await openApp(context, origin, mode, PLACE[name], rows, false);
      errors.push(...opened.errors);
      page = opened.page;
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(700);
      await prepare(page, name, false).catch((error: unknown) => note(`PREPARE FAILED AGAIN ${name} ${mode}: ${String(error).slice(0, 400)}`));
      // Only looked at and said: the window keeps the height and the row count chosen above (a second cut would cut list rows).
      const again = await cleanBottom(page, Math.min(LAP_MIN, height - 60), height, ROOT[name], true);
      note(`CLEAN AGAIN ${file} (window ${width}x${height}): bottom ${again.y}: ${again.why}; ${again.at}`);
    }
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(600);
    const clip = { x: 0, y: 0, width, height };
    await shootWindow(context, page, file, clip);
    await noteLook(page, file, clip, errors);
    // SPARES (to look at, only when asked for with FY_SPARES=1): the tall page from its top, and the Time window at the frame's width (stacked).
    if (mode === 'light' && process.env.FY_SPARES === '1') {
      if (name === 'time') {
        await page.setViewportSize({ width: LAP_W, height: LAP_MAX });
        await page.waitForTimeout(1200);
        await shootWindow(context, page, `x-p5-${name}-lap-${mode}-w${LAP_W}`, { x: 0, y: 0, width: LAP_W, height: LAP_MAX });
        note(`SPARE x-p5-${name}-lap-${mode}-w${LAP_W}: the same ferret page at ${LAP_W}x${LAP_MAX}; side "${await page.evaluate(() => document.querySelector('.fy-ferret-row')?.getAttribute('data-side-expanded') ?? 'not expanded')}"; expand buttons ${await page.locator('[data-side-expand]').count()}`);
      } else {
        await page.setViewportSize({ width, height: 1_040 });
        await page.waitForTimeout(900);
        if (name === 'plans') await bring(page, 'section[aria-label="What is left, all logins together"]');
        await page.waitForTimeout(600);
        await shootWindow(context, page, `x-p5-${name}-lap-${mode}-tall`, { x: 0, y: 0, width, height: 1_040 });
        note(`SPARE x-p5-${name}-lap-${mode}-tall: ${width}x1040`);
      }
    }
    expect(errors.filter(one => !/fake machine has no answer/u.test(one))).toEqual([]);
  } finally {
    await context.close();
  }
};

/** A PHONE PICTURE: the same state at PH_W css wide, from the top of the screen down to the last whole row within PH_MAX css px. */
const phone = async (name: Name, mode: Mode): Promise<void> => {
  const origin = server?.origin ?? '';
  const file = `p5-${name}-ph-${mode}`;
  const context = await paintContext(browser, { mode, width: PH_W, height: PH_H, touch: true });
  const errors: string[] = [];
  try {
    await block(context, origin);
    const opened = await openApp(context, origin, mode, PLACE[name], ROWS_MAX, true);
    errors.push(...opened.errors);
    const { page } = opened;
    await prepare(page, name, true).catch((error: unknown) => note(`PREPARE FAILED ${name} ${mode} phone: ${String(error).slice(0, 400)}`));
    // The Commands picture starts at its own heading (the Insights head and tabs above it are left out), so that two or more whole rows show.
    const fromTop =
      name === 'runs'
        ? await page.evaluate(() => Math.max(0, Math.floor((document.querySelector('[data-fold="commands"]')?.getBoundingClientRect().top ?? 0) - 8)))
        : 0;
    const clean = await cleanBottom(page, name === 'plans' ? 300 : name === 'runs' ? fromTop + 300 : PH_MIN, name === 'plans' ? 362 : name === 'runs' ? fromTop + PH_RUNS : PH_MAX, ROOT_PHONE[name], false);
    note(`CLEAN ${file} (screen ${PH_W}x${PH_H}): bottom ${clean.y}: ${clean.why}; ${clean.at}`);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(600);
    const height = name === 'runs' ? Math.min(PH_RUNS, Math.round(clean.y) - fromTop) : Math.min(PH_MAX, Math.round(clean.y));
    const clip = { x: 0, y: fromTop, width: PH_W, height };
    await shootWindow(context, page, file, clip);
    await noteLook(page, file, clip, errors);
    if (mode === 'light') {
      await shootWindow(context, page, `x-p5-${name}-ph-${mode}-screen`, { x: 0, y: 0, width: PH_W, height: PH_H });
      note(`SPARE x-p5-${name}-ph-${mode}-screen: the whole phone screen ${PH_W}x${PH_H}`);
    }
    expect(errors.filter(one => !/fake machine has no answer/u.test(one))).toEqual([]);
  } finally {
    await context.close();
  }
};

describe('round 9 part 5: every minute, every token, every dollar, in Paint', () => {
  for (const mode of ['light', 'dark'] as const)
    for (const name of NAMES) {
      it(`lap ${name} ${mode}`, async () => {
        if (!want(name) || PHONE_ONLY) return;
        if (failure !== '') throw new Error(failure);
        await laptop(name, mode);
      }, 300_000);
      it(`ph ${name} ${mode}`, async () => {
        if (!want(name)) return;
        if (failure !== '') throw new Error(failure);
        await phone(name, mode);
      }, 300_000);
    }
});
