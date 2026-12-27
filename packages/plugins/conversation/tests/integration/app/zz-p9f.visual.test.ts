/**
 * THROWAWAY (never merged): ROUND 9, PART 8 ("Plans, tasks and decisions that outlive the chat") IN THE WINDOW, IN PAINT.
 *
 * THE REAL APP (the real `App` over the real generated surfaces, served as the app's own test support serves it) over the story's fake
 * machine (`packages/app/tests/integration/fixtures/zz-p9f-scene.tsx`: the round-8 six ferrets of two projects, three asks that need the
 * owner, two notices, five tasks). No kit guard and no kit paper: the app wears Paint by itself from `?style=paint&palette=watercolour&mode=…`.
 *
 *   p8-inbox-<lap|ph>-<mode>   the Inbox: the app's OVERLAY screen over Kai's chat, reached by a press on its own icon (as a person does)
 *   p8-ask-<lap|ph>-<mode>     Kai's open ask: reached by a press on the first Inbox row (the ask, the options, the real composer)
 *   p8-tasks-<lap|ph>-<mode>   Kai's "Tasks" tab, reached by a press on its chip, then pressed open to the whole chat (the app's own Expand)
 *   p8-plan-<lap|ph>-<mode>    the page of a task whose plan was written first (`/d/ws/task/F34`)
 *
 *   x-p8-<scene>-lap-light-fit        a SPARE: the laptop window made as short as its list is full (no empty band under the last row)
 *   x-p8-tasks-lap-<mode>-side        a SPARE: the Tasks tab as it stands in the side column, not expanded
 *   x-p8-<scene>-ph-<mode>-screen     a SPARE: the whole phone screen, to look at
 *   prev-light-… / prev-dark-…        the same picture flattened over the page's light / dark colour, only to LOOK at
 *
 * WHAT THE TEST DOES BY HAND (said in FINAL.md): (1) the list is put on "All" by a click, as a person taps it (one row is an agent);
 * (2) on the laptop the Stop button beside "Your turn" is made INVISIBLE by ONE CSS line (`NO_STOP`: its box stays), the round-8 rule;
 * (3) every step to a scene is a real press on the app's own control, except the task page, which is opened by its address.
 *
 * Proof lines go to `<FY_TRIAL_DIR>/measure.txt`. `FY_SITE_ONLY=lap,ph,fit,side` narrows a run; `FY_SCENES=inbox,ask` narrows the scenes.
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
const SCENES_ALL = ['inbox', 'ask', 'tasks', 'plan'] as const;
type Scene = (typeof SCENES_ALL)[number];
const SCENES = SCENES_ALL.filter(scene =>
  (process.env.FY_SCENES ?? '').split(',').includes(scene) || (process.env.FY_SCENES ?? '') === '',
);

const SCENE = resolve(packageRoot, '../../../../../app/tests/integration/fixtures/zz-p9f-scene.tsx');
const PACK = resolve(packageRoot, '../../../../../app/src/theme/packs/style/paint');
const CSS = 'html,body{margin:0}body{padding:0}';

/** The landing page rounds a window picture at 14 css px (`stage.css`: `.winw img { border-radius: 14px }`) and adds the shadow itself. */
const RADIUS = 14;
const LAP_W = 860;
const LAP_H = 620;
const PH_W = 340;
const PH_H = 740;
const PH_MAX = 420;
/** Today's app draws Stop beside "Your turn" for every running ferret on a laptop; the owner's word is no Stop (round 8). */
const NO_STOP = '[data-ferret-stop]{visibility:hidden !important}';
const GROUND: Readonly<Record<Mode, string>> = { light: '#faf5ec', dark: '#14152c' };

let browser: Browser;
let directory = '';
let server: PaintServer | undefined;
let built: Built | undefined;
let failure = '';

beforeAll(async () => {
  browser = await sharedChromium();
  await mkdir(OUT, { recursive: true });
  directory = await mkdtemp(join(tmpdir(), 'ferretry-site-p9f-'));
  try {
    built = await buildScene(packageRoot, join(directory, 'p9f'), SCENE);
    note(`BUILT p9f: ${SCENE}`);
  } catch (error) {
    failure = String(error);
    note(`BUILD FAILED p9f: ${String(error).slice(0, 2400)}`);
  }
  if (built !== undefined)
    server = startPaintServer({ built: [built], pages: { [SCENE]: { css: CSS } }, packFolder: PACK, note });
}, 600_000);

afterAll(async () => {
  if (server !== undefined) note(`SERVED ${server.served()}`);
  server?.stop();
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}
interface Row extends Box {
  readonly text: string;
}
interface Measured {
  readonly window: readonly [number, number];
  readonly axes: string;
  readonly drawerClass: string;
  readonly segments: string;
  readonly heads: readonly Row[];
  readonly listBox: Box | null;
  readonly listRows: readonly (Row & { readonly bottom: number; readonly whole: boolean; readonly mark: string; readonly active: boolean })[];
  readonly needsRows: readonly Row[];
  readonly contentBottom: number;
  readonly blankUnder: number;
  readonly newFerret: Box | null;
  readonly statusLine: string;
  readonly stops: number;
  readonly stopHidden: number;
  readonly main: Box | null;
  readonly overlays: readonly string[];
  readonly inboxFilters: string;
  readonly inboxRows: readonly Row[];
  readonly askLines: readonly string[];
  readonly side: Box | null;
  readonly sideDensity: string;
  readonly sideLanes: readonly Row[];
  readonly sideButtons: readonly string[];
  readonly taskSections: readonly Row[];
  readonly fonts: string;
  readonly smallest: string;
}

const fmt = (b: Box | null): string =>
  b === null ? '-' : `${b.w.toFixed(1)}x${b.h.toFixed(1)} at ${b.x.toFixed(1)},${b.y.toFixed(1)} (right ${(b.x + b.w).toFixed(1)}, bottom ${(b.y + b.h).toFixed(1)})`;
const flatOne = (words: string): string => words.replace(/\s+/gu, ' ').trim();

const measure = (page: Page): Promise<Measured> =>
  page.evaluate(() => {
    const box = (el: Element | null): { x: number; y: number; w: number; h: number } | null => {
      if (el === null) return null;
      const b = el.getBoundingClientRect();
      return { x: b.left, y: b.top, w: b.width, h: b.height };
    };
    const flat = (words: string): string => words.replace(/\s+/gu, ' ').trim();
    const rowOf = (el: Element, textOf: (one: Element) => string) => {
      const b = el.getBoundingClientRect();
      return { text: textOf(el), x: b.left, y: b.top, w: b.width, h: b.height };
    };
    const drawer = document.querySelector('.fy-drawer');
    const main = document.querySelector('.fy-main');
    const listBox = document.querySelector('.fy-drawer__list .fy-sbar__list, .fy-sbar__list');
    const lb = listBox?.getBoundingClientRect() ?? null;
    const listRows =
      listBox === null
        ? []
        : ([...listBox.querySelectorAll('[data-sbar-row]')] as HTMLElement[]).map(li => {
            const link = li.querySelector('.fy-sbar__session');
            const b = li.getBoundingClientRect();
            return {
              text: flat(link?.querySelector('.fy-sbar__name')?.textContent ?? '').slice(0, 44),
              x: b.left,
              y: b.top,
              w: b.width,
              h: b.height,
              bottom: b.bottom,
              whole: lb === null || (b.top >= lb.top - 0.5 && b.bottom <= lb.bottom + 0.5),
              mark: li.querySelector('[role="img"]')?.getAttribute('title') ?? '',
              active: link?.getAttribute('aria-current') === 'page',
            };
          });
    const heads =
      listBox === null
        ? []
        : ([...listBox.querySelectorAll('.fy-sbar__project')] as HTMLElement[]).map(h => rowOf(h, one => flat(one.textContent ?? '')));
    const needsRows = ([...document.querySelectorAll('[data-sbar-needs-you], [data-sbar-needs-more]')] as HTMLElement[]).map(one =>
      rowOf(one, el => flat(el.textContent ?? '').slice(0, 44)),
    );
    const contentBottom = [...heads, ...listRows, ...needsRows].reduce((lowest, one) => Math.max(lowest, one.y + one.h), 0);
    const texts: { size: number; words: string }[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const words = flat(node.textContent ?? '');
      const el = node.parentElement;
      if (words === '' || el === null) continue;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (cs.display === 'none' || cs.visibility === 'hidden' || r.width === 0 || r.height === 0) continue;
      if (r.bottom <= 0 || r.top >= window.innerHeight || r.right <= 0 || r.left >= window.innerWidth) continue;
      texts.push({ size: Number.parseFloat(cs.fontSize), words: words.slice(0, 30) });
    }
    const bySize = new Map<number, number>();
    for (const one of texts) bySize.set(one.size, (bySize.get(one.size) ?? 0) + 1);
    const stopButtons = [...document.querySelectorAll('[data-ferret-stop]')] as HTMLElement[];
    const side = document.querySelector('[data-board-side]');
    const askPage = document.querySelector('[data-asks-page]:not(.fy-places), [data-ask-page], .fy-ask');
    const navBadge = [...document.querySelectorAll('.fy-nav__item')].map(one => flat(one.textContent ?? ''));
    const overlays = [...document.querySelectorAll('[data-overlay], [role="dialog"], .fy-overlay')].map(one =>
      `${one.tagName.toLowerCase()}.${one.className.toString().slice(0, 40)} "${flat(one.textContent ?? '').slice(0, 30)}"`,
    );
    return {
      window: [window.innerWidth, window.innerHeight],
      axes: `${document.documentElement.dataset.style ?? '-'}/${document.documentElement.dataset.palette ?? '-'}/${document.documentElement.dataset.mode ?? '-'}`,
      drawerClass: drawer?.className ?? '',
      segments: [...document.querySelectorAll('.fy-drawer .fy-sbar__seg')]
        .map(b => `${flat(b.textContent ?? '')}${b.getAttribute('aria-pressed') === 'true' ? '*' : ''}`)
        .join(' | '),
      heads,
      listBox: box(listBox),
      listRows,
      needsRows,
      contentBottom,
      blankUnder: lb === null ? -1 : lb.bottom - contentBottom,
      newFerret: box(document.querySelector('.fy-drawer [class*="new"]')),
      statusLine: flat(document.querySelector('.fy-ferret-statusline')?.textContent ?? '').slice(0, 100),
      stops: stopButtons.filter(b => b.getBoundingClientRect().width > 0 && getComputedStyle(b).visibility !== 'hidden').length,
      stopHidden: stopButtons.length,
      main: box(main),
      overlays: [...overlays, `NAV ${navBadge.join(' | ')}`],
      inboxFilters: [...document.querySelectorAll('[data-inbox-filter]')]
        .map(b => `${flat(b.textContent ?? '')}${b.getAttribute('aria-pressed') === 'true' ? '*' : ''}`)
        .join(' | '),
      inboxRows: ([...document.querySelectorAll('.fy-inbox-row')] as HTMLElement[]).map(one =>
        rowOf(one, el => flat(el.textContent ?? '').slice(0, 70)),
      ),
      askLines:
        askPage === null
          ? []
          : ([...askPage.querySelectorAll('h1, h2, h3, legend, [data-need], button')] as HTMLElement[])
              .map(one => `${one.tagName.toLowerCase()}:${flat(one.textContent ?? '').slice(0, 50)}`)
              .filter(one => one.length > 4)
              .slice(0, 30),
      side: box(side),
      sideDensity: side?.getAttribute('data-density') ?? '',
      sideLanes:
        side === null
          ? []
          : ([...side.querySelectorAll('[data-lane], .fy-board-lane, section, h3')] as HTMLElement[])
              .map(one => rowOf(one, el => flat(el.textContent ?? '').slice(0, 50)))
              .filter(one => one.h > 8),
      sideButtons:
        side === null
          ? []
          : ([...side.querySelectorAll('button')] as HTMLElement[])
              .map(one => one.getAttribute('aria-label') ?? flat(one.textContent ?? ''))
              .filter(one => one !== ''),
      taskSections: ([...document.querySelectorAll('[data-section], .fy-detail section, article section')] as HTMLElement[])
        .map(one => rowOf(one, el => `${el.getAttribute('data-section') ?? el.tagName.toLowerCase()}:${flat(el.textContent ?? '').slice(0, 44)}`))
        .filter(one => one.h > 8)
        .slice(0, 14),
      fonts: [...bySize].sort((a, b) => a[0] - b[0]).map(([size, count]) => `${size} x${count}`).join(', '),
      smallest: texts.sort((a, b) => a.size - b.size).slice(0, 22).map(one => `${one.size} "${one.words}"`).join(' | '),
    };
  });

const block = async (context: BrowserContext, origin: string): Promise<void> => {
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
};

const settle = async (page: Page, tag: string): Promise<void> => {
  try {
    await settled(page, { within: 30_000 });
  } catch (error) {
    note(`SETTLE ${tag}: ${String(error).slice(0, 240)}`);
    await page.waitForTimeout(1500);
  }
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(700);
};

/** Opens Kai's page and waits until it is still. `all`: the list is put on "All" by a click (one of the six is an agent). */
const ERRORS = new WeakMap<Page, string[]>();
const watch = (page: Page): string[] => {
  const errors: string[] = [];
  ERRORS.set(page, errors);
  page.on('pageerror', error => errors.push(String(error)));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  return errors;
};

const openChat = async (context: BrowserContext, origin: string, mode: Mode, all: boolean): Promise<Page> => {
  const page = await context.newPage();
  watch(page);
  const query = new URLSearchParams({ e: SCENE, theme: `watercolour-${mode}`, style: 'paint', palette: 'watercolour', mode });
  await page.goto(`${origin}/d/ws/ferrets/kai/chat?${query}`);
  await page.waitForSelector('[data-composer-send]', { timeout: 150_000 });
  await settle(page, `chat ${mode}`);
  if (all) {
    const every = page.locator('.fy-drawer [data-sbar-filter="all"]');
    const segments = await every.count();
    if (segments > 0) {
      await every.first().click();
      await page.waitForTimeout(700);
    }
    note(`LIST put on "All": segment found ${segments}`);
  }
  return page;
};

/** The app's own Inbox entry (the drawer's icon bar on a laptop, the bottom bar on a phone). */
const INBOX_ENTRY = 'a.fy-nav__item[href$="/agenda"], a.fy-nav__item[title="Inbox"]';

const press = async (page: Page, selector: string, what: string): Promise<boolean> => {
  const target = page.locator(selector);
  const count = await target.count();
  for (let index = 0; index < count; index++) {
    const one = target.nth(index);
    if (!(await one.isVisible())) continue;
    await one.click();
    await settle(page, what);
    note(`PRESS ${what}: pressed ${selector} (of ${count})`);
    return true;
  }
  note(`PRESS ${what}: NOT FOUND or not visible ${selector} (count ${count})`);
  return false;
};

/** Which view of the expanded Tasks page a laptop shot uses (the named files: the list; a spare: the Kanban). */
let TASKS_VIEW: 'list' | 'kanban' = 'list';

/** The Tasks tab, in the side column (a laptop) or in the chip row (a phone), tried in this order. */
const TASKS_CHOICES = [
  '[role="menu"] [role="menuitem"]:has-text("Tasks")',
  '[role="menuitem"]:has-text("Tasks")',
  '[role="menu"] button:has-text("Tasks")',
  '[role="menu"] :text-is("Tasks")',
];

/** Goes from Kai's page to a scene by the app's own controls (the task page by its address). */
const reach = async (
  context: BrowserContext,
  page: Page,
  origin: string,
  scene: Scene,
  mode: Mode,
  how: { readonly phone: boolean; readonly expand: boolean },
): Promise<Page> => {
  const address = (path: string): string =>
    `${origin}${path}?${new URLSearchParams({ e: SCENE, theme: `watercolour-${mode}`, style: 'paint', palette: 'watercolour', mode })}`;
  if (scene === 'plan') {
    await page.goto(address('/d/ws/task/F34'));
    await page.waitForTimeout(2500);
    await settle(page, 'task page');
    const hidden = await page.evaluate(() => {
      let n = 0;
      for (const el of document.querySelectorAll('a, button')) {
        if ((el.textContent ?? '').replace(/\s+/gu, ' ').trim() === 'Board') {
          (el as HTMLElement).style.visibility = 'hidden';
          n += 1;
        }
      }
      return n;
    });
    note(`BOARD-WORDS hidden by one style line on ${hidden} link(s) of the task page`);
    if (!how.phone) await press(page, '.fy-drawer [data-sbar-filter="all"]', 'list on All');
    return page;
  }
  if (scene === 'inbox') {
    if (!(await press(page, INBOX_ENTRY, 'the Inbox icon'))) {
      await page.goto(address('/d/ws/agenda'));
      await page.waitForTimeout(2500);
      await settle(page, 'inbox by address');
    }
    return page;
  }
  if (scene === 'ask') {
    await press(page, INBOX_ENTRY, 'the Inbox icon');
    if (!(await press(page, '.fy-inbox-row .fy-ask-row__open', 'the first Inbox row'))) await page.goto(address('/d/ws/agenda/kai/A41'));
    await page.waitForTimeout(2500);
    return page;
  }
  if (!how.phone) await press(page, '[data-side-toggle]', 'Show side panels');
  await press(page, '[data-phone-new-tab]', 'New tab (+)');
  const menu = await page.evaluate(() =>
    [...document.querySelectorAll('[role="menu"], [role="menuitem"], [role="listbox"], [role="option"]')].map(
      one => `${one.getAttribute('role')}:${(one.textContent ?? '').replace(/\s+/gu, ' ').trim().slice(0, 70)}`,
    ),
  );
  note(`MENU ${scene} ${mode}: ${menu.join(' ; ')}`);
  let chose = false;
  for (const selector of TASKS_CHOICES) if (!chose) chose = await press(page, selector, 'Tasks in the menu');
  if (how.expand && !how.phone) {
    await press(
      page,
      'button[aria-label="Expand the tasks to the whole chat"], button[title="Expand the tasks to the whole chat"]',
      'Expand the tasks to the whole chat',
    );
    await press(page, `[data-board-side] button:has-text("${TASKS_VIEW === 'kanban' ? 'Kanban' : 'List'}")`, `the ${TASKS_VIEW} view`);
  }
  const tabs = await page.evaluate(() =>
    [...document.querySelectorAll('[role="tab"], [data-phone-chip]')].map(
      one => `${(one.textContent ?? '').replace(/\s+/gu, ' ').trim().slice(0, 24)}|${one.getAttribute('data-phone-chip') ?? ''}`,
    ),
  );
  note(`TABS-AFTER ${scene} ${mode}: ${tabs.join(' ; ')}`);
  return page;
};

/** Writes the PNG, then its WebP twin with ALPHA outside a rounded window (the radius in css px), and two flattened previews to look at. */
const shootWindow = async (
  context: BrowserContext,
  page: Page,
  file: string,
  clip: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
): Promise<void> => {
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

const noteSeen = async (page: Page, file: string): Promise<void> => {
  const seen = await page.evaluate(() => {
    const list = ((window as unknown as { __seen?: string[] }).__seen ?? []) as string[];
    const none = ((window as unknown as { __fakeRequests?: string[] }).__fakeRequests ?? []) as string[];
    const counts = new Map<string, number>();
    for (const one of list) {
      const who = one.slice(0, one.indexOf(' '));
      counts.set(who, (counts.get(who) ?? 0) + 1);
    }
    const unique = [...new Set(list)].map(one => one.replace(/\?[^\s]*$/u, match => (match.length > 150 ? `${match.slice(0, 150)}…` : match)));
    return { counts: [...counts].map(([who, n]) => `${who} ${n}`).join(', '), unique, none: [...new Set(none)] };
  });
  note(`SEEN ${file}: ${seen.counts}; NONE: ${seen.none.join(' | ') || 'nothing unanswered'}`);
  note(`ISSUES ${file}: ${(await page.evaluate(() => ((window as unknown as { __issues?: string[] }).__issues ?? []).join(' || '))) || 'none'}`);
  note(`SEEN-LIST ${file}: ${seen.unique.join(' | ')}`);
};

const noteAll = (file: string, g: Measured): void => {
  note(
    `PAGE-STATE ${file}: window ${g.window.join('x')}; axes ${g.axes}; drawer "${g.drawerClass}"; segments "${g.segments}"; status "${g.statusLine}"; Stop buttons ${g.stopHidden}, drawn ${g.stops}; main ${fmt(g.main)}`,
  );
  note(`LIST ${file}: list box ${fmt(g.listBox)}; blank under the last row ${g.blankUnder.toFixed(1)} css px; new-ferret ${fmt(g.newFerret)}`);
  note(`HEADS ${file}: ${g.heads.map(h => `"${h.text}" y${h.y.toFixed(0)} h${h.h.toFixed(0)}`).join(' | ')}`);
  note(
    `ROWS ${file}: ${g.listRows.map(row => `"${row.text}"${row.active ? ' [selected]' : ''} ${row.mark} y${row.y.toFixed(0)} h${row.h.toFixed(0)}${row.whole ? '' : ' (CUT)'}`).join(' | ')}`,
  );
  note(`NEEDS-YOU ${file}: ${g.needsRows.map(row => `"${row.text}" y${row.y.toFixed(0)} h${row.h.toFixed(0)}`).join(' | ') || 'none'}`);
  note(`OVERLAYS ${file}: ${g.overlays.slice(0, 6).join(' | ')}`);
  note(`INBOX ${file}: filters "${g.inboxFilters}"; rows ${g.inboxRows.map(row => `"${row.text}" ${row.w.toFixed(0)}x${row.h.toFixed(0)} at y${row.y.toFixed(0)}`).join(' | ')}`);
  note(`ASK ${file}: ${g.askLines.join(' | ')}`);
  note(
    `TASKS ${file}: side ${fmt(g.side)} density "${g.sideDensity}"; lanes ${g.sideLanes.map(row => `"${row.text}" ${row.w.toFixed(0)}x${row.h.toFixed(0)} y${row.y.toFixed(0)}`).join(' | ')}; buttons ${g.sideButtons.join(' | ')}`,
  );
  note(`PLAN ${file}: ${g.taskSections.map(row => `"${row.text}" ${row.w.toFixed(0)}x${row.h.toFixed(0)} at y${row.y.toFixed(0)}`).join(' | ')}`);
  note(`FONTS ${file}: ${g.fonts}`);
  note(`SMALLEST ${file}: ${g.smallest}`);
};

const noteLook = async (page: Page, file: string, errors: readonly string[]): Promise<void> => {
  note(`LOOK ${file}\n  ${await lookReport(page)}`);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  note(
    `PAGE ${file} window ${await page.evaluate(() => `${window.innerWidth}x${window.innerHeight}`)} overflow-x ${overflow} errors ${errors.length}${errors.length > 0 ? ` :: ${errors.slice(0, 3).join(' | ').slice(0, 500)}` : ''}`,
  );
};

/** The laptop height at which the list is full (no empty band under its last row): measured at LAP_H, one number per scene. */
const FIT_H = new Map<string, number>();
const LEAST_H = 360;

/** THE LAPTOP WINDOW of one scene: the whole window at LAP_W x LAP_H (or `height`), the list on "All", the Stop button hidden. */
const laptop = async (scene: Scene, mode: Mode, height: number, name: string, expand: boolean): Promise<void> => {
  const origin = server?.origin ?? '';
  const context = await paintContext(browser, { mode, width: LAP_W, height, touch: false });
  let refit = 0;
  try {
    await block(context, origin);
    const page = await openChat(context, origin, mode, true);
    const errors = ERRORS.get(page) ?? [];
    await reach(context, page, origin, scene, mode, { phone: false, expand });
    await page.addStyleTag({ content: NO_STOP });
    await page.waitForTimeout(500);
    let shotH = height;
    if (scene === 'tasks' && !expand) {
      // Whole rows: the window is as tall as two whole lanes need (the stacked list lays out on the window's height, so: measure, set, measure again).
      for (let step = 0; step < 7; step++) {
        await page.setViewportSize({ width: LAP_W, height: shotH });
        await page.waitForTimeout(450);
        const lanes = await page.evaluate(() => {
          const side = document.querySelector('[data-board-side]');
          const boxes = side === null ? [] : [...side.querySelectorAll('section, [data-lane], .fy-board-lane')].map(one => one.getBoundingClientRect());
          return boxes
            .filter(r => r.width > 300 && r.height > 60 && r.height < 200)
            .map(r => ({ top: r.top, bottom: r.bottom }))
            .sort((a, b) => a.top - b.top);
        });
        const second = lanes[1];
        const third = lanes[2];
        if (second === undefined) {
          note(`FITTASKS ${name}: only ${lanes.length} lane box(es) at window ${shotH}`);
          break;
        }
        const want = Math.ceil(second.bottom + 4);
        note(`FITTASKS ${name}: window ${shotH}: lane 2 ends ${second.bottom.toFixed(1)}, lane 3 starts ${third === undefined ? 'none' : third.top.toFixed(1)}; want ${want}`);
        if (want === shotH) break;
        shotH = want;
      }
      const verify = await cleanLine(page, shotH - 1, shotH, 'high', 250);
      note(`CUTVERIFY ${name}: window ${shotH}: bottom edge clean=${verify.clean}`);
    }
    if (scene === 'tasks' && expand) {
      // Whole rows only: the window ends on the highest line of the right pane that no card or lane cuts.
      const cut = await cleanLine(page, height - 200, height, 'high', 250);
      note(`CUT ${name}: highest clean line ${cut.y} (${cut.why}${cut.clean ? '' : ', NOT clean'}) of the window ${height}`);
      if (height === LAP_H && cut.clean && cut.y < LAP_H - 1) refit = Math.ceil(cut.y);
    }
    if (refit === 0) {
    const g = await measure(page);
    noteAll(name, g);
    // Measured at LAP_H: the window height that leaves 24 css px under the last row of the drawer (the foot keeps its own place).
    if (height === LAP_H && g.blankUnder > 48)
      FIT_H.set(scene, Math.max(scene === 'ask' ? 490 : LEAST_H, Math.min(LAP_H, Math.round(LAP_H - g.blankUnder + 24))));
    else if (height === LAP_H) FIT_H.set(scene, LAP_H);
    await shootWindow(context, page, name, { x: 0, y: 0, width: LAP_W, height: shotH });
    await noteLook(page, name, errors);
    await noteSeen(page, name);
    if (errors.length > 0) note(`ERRORS ${name}: ${errors.slice(0, 4).join(' | ').slice(0, 900)}`);
    }
  } finally {
    await context.close();
  }
  if (refit > 0) await laptop(scene, mode, refit, name, expand);
};

/** A clean horizontal line (no text line, drawn box or icon cut through) in [from, to]: the one nearest `to` for `high`, nearest `from` for `low`. */
const cleanLine = (page: Page, from: number, to: number, near: 'high' | 'low', minLeft = 0): Promise<{ readonly y: number; readonly clean: boolean; readonly why: string }> =>
  page.evaluate(
    ({ from: start, to: end, near: side, minLeft: edge }) => {
      const bottom = window.innerHeight;
      interface R {
        readonly top: number;
        readonly bottom: number;
        readonly left: number;
        readonly what: string;
      }
      const alpha = (colour: string): number => {
        const match = /rgba?\(([^)]+)\)/u.exec(colour);
        if (match === null) return colour === 'transparent' ? 0 : 1;
        const parts = (match[1] ?? '').split(/[ ,/]+/u).filter(part => part !== '');
        return parts.length >= 4 ? Number.parseFloat(parts[3] ?? '1') : 1;
      };
      const deco: R[] = [];
      const texts: R[] = [];
      const leaves: R[] = [];
      const leafSelector = 'li, article, section, [data-ask], [data-task], .fy-message, [role="button"], button, fieldset, h1, h2';
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const words = (node.textContent ?? '').replace(/\s+/gu, ' ').trim();
        if (words === '') continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const rect of range.getClientRects())
          if (rect.height > 0.5 && rect.width > 0.5) texts.push({ top: rect.top, bottom: rect.bottom, left: rect.left, what: `text "${words.slice(0, 20)}"` });
      }
      for (const el of [document.body, ...document.body.querySelectorAll('*')] as HTMLElement[]) {
        if (el === document.body) continue;
        const r = el.getBoundingClientRect();
        if (r.height < 0.5 || r.width < 0.5 || r.height > 360 || r.bottom < start - 450 || r.top > end + 450) continue;
        const cs = getComputedStyle(el);
        const name = `${el.tagName.toLowerCase()}.${el.className.toString().slice(0, 24)}`;
        if (
          alpha(cs.backgroundColor) > 0.01 ||
          cs.backgroundImage !== 'none' ||
          cs.boxShadow !== 'none' ||
          (Number.parseFloat(cs.borderTopWidth) > 0 && alpha(cs.borderTopColor) > 0.01) ||
          (Number.parseFloat(cs.borderBottomWidth) > 0 && alpha(cs.borderBottomColor) > 0.01) ||
          el.tagName.toLowerCase() === 'svg' ||
          el.tagName.toLowerCase() === 'img'
        )
          deco.push({ top: r.top, bottom: r.bottom, left: r.left, what: `box ${name}` });
        else if (el.matches(leafSelector) && r.height > 14 && r.height < 260) leaves.push({ top: r.top, bottom: r.bottom, left: r.left, what: `leaf ${name} ${Math.round(r.height)}` });
      }
      const obstacles = [...texts, ...deco].filter(one => one.left >= edge - 0.5);
      const straddle = (y: number): R[] => obstacles.filter(one => one.top < y - 0.5 && one.bottom > y + 0.5);
      const clean = (y: number): boolean => straddle(y).length === 0;
      const half = (x: number): number => Math.ceil(x * 2) / 2;
      const leafLines = [...new Set(leaves.map(one => half(one.top)))].sort((a, b) => a - b);
      // A box that fills the whole band (a sheet, a column) is cut by no line: only what ENDS inside the band counts.
      const band = obstacles.filter(one => one.top < end && one.bottom > start);
      const edgeLines = [...new Set(band.flatMap(one => [half(one.top), half(one.bottom)]))].sort((a, b) => a - b);
      for (const [index, lines] of [leafLines, [...leafLines, ...edgeLines], edgeLines].entries()) {
        const inside = lines.filter(y => y >= start && y <= end).sort((a, b) => (side === 'high' ? b - a : a - b));
        for (const y of inside)
          if (clean(y)) return { y, clean: true, why: `phase ${index + 1}` };
      }
      return { y: side === 'high' ? end : start, clean: clean(side === 'high' ? end : start), why: 'NO CLEAN LINE: the limit itself' };
    },
    { from, to, near, minLeft },
  );

/** THE PHONE picture of one scene: a strip of at most PH_MAX css px that starts where the scene starts, whole rows only. */
const phone = async (scene: Scene, mode: Mode): Promise<void> => {
  const origin = server?.origin ?? '';
  const file = `p8-${scene}-ph-${mode}`;
  // The ask is shot in a small phone (340 x 540) so its message box stands under the answer, not a screen away; the plan page in a tall one.
  const windowH = scene === 'ask' ? 587 : scene === 'plan' ? 900 : PH_H;
  const PHW = scene === 'inbox' ? 390 : PH_W; // the Inbox is shot at the real 390 phone (its tab row holds Done); the page shows it at 340 wide
  const context = await paintContext(browser, { mode, width: PHW, height: windowH, touch: true });
  try {
    await block(context, origin);
    const page = await openChat(context, origin, mode, false);
    const errors = ERRORS.get(page) ?? [];
    await reach(context, page, origin, scene, mode, { phone: true, expand: false });
    const bottom = await page.evaluate(() => window.innerHeight);
    const marks = await page.evaluate(() => {
      const labelTop = (word: string): number | null => {
        const hit = [...document.querySelectorAll('body *')].find(el => el.children.length === 0 && (el.textContent ?? '').trim() === word);
        return hit === undefined ? null : hit.getBoundingClientRect().top;
      };
      const tabs = document.querySelector('[role="tablist"]') ?? document.querySelector('[data-phone-chip]');
      return {
        tabs: tabs === null ? null : tabs.getBoundingClientRect().top,
        ask: labelTop('Ask'),
        opt: labelTop('Merge now'),
        listBottom: Math.max(
          0,
          ...[...document.querySelectorAll('ol')]
            .filter(one => (one.textContent ?? '').includes('register route'))
            .map(one => one.getBoundingClientRect().bottom),
        ),
        lastRow: Math.max(0, ...[...document.querySelectorAll('.fy-inbox-row')].map(one => one.getBoundingClientRect().bottom)),
      };
    });
    note(`PHONE-MARKS ${file}: window ${windowH}; tab row ${marks.tabs}; Ask label ${marks.ask}; opt ${marks.opt}; last step ${marks.listBottom}; last inbox row ${marks.lastRow}`);
    let y = 0;
    let height = PH_MAX;
    let how = 'from the top, 420 tall';
    if (scene === 'ask' && marks.opt !== null) {
      y = Math.max(0, Math.floor(marks.opt - 16));
      height = bottom - y;
      how = 'from 16 px over the first option to the foot';
    } else if (scene === 'ask') {
      const cutAt = await cleanLine(page, bottom - PH_MAX, bottom - 330, 'low');
      y = cutAt.y;
      height = bottom - y;
      how = `the foot of the screen from a clean line (${cutAt.why}${cutAt.clean ? '' : ', NOT clean'})`;
    } else if (scene === 'inbox' && marks.lastRow > 0 && marks.lastRow + 14 < PH_MAX) {
      height = Math.ceil(marks.lastRow + 14);
      how = `from the top to 14 px under the last Inbox row (${marks.lastRow.toFixed(0)})`;
    } else if (scene === 'plan' && marks.ask !== null) {
      y = Math.max(0, Math.floor(marks.ask - 14));
      const end = Math.ceil(marks.listBottom + 14);
      if (end - y <= PH_MAX) {
        height = end - y;
        how = `from 14 px over the Ask label (${y}) to 14 px under the last step (${end})`;
      } else {
        // The Ask label does not fit with all four steps: the strip starts at the first clean line under it (the quote), ends 14 px under the last step.
        const cutAt = await cleanLine(page, end - PH_MAX, end - 330, 'low');
        y = Math.floor(cutAt.y);
        height = end - y;
        how = `from the first clean line (${y}: ${cutAt.why}${cutAt.clean ? '' : ', NOT clean'}) to 14 px under the last step (${end})`;
      }
    } else {
      y = scene === 'tasks' && marks.tabs !== null ? Math.max(0, Math.floor(marks.tabs - 6)) : 0;
      const cutAt = await cleanLine(page, Math.min(y + 260, bottom - 40), Math.min(y + PH_MAX, bottom), 'high');
      height = Math.ceil(cutAt.y - y);
      how = `from ${y} to a clean line (${cutAt.why}${cutAt.clean ? '' : ', NOT clean'})`;
    }
    note(`PHONE ${file}: ${how}; strip y ${y} height ${height}; picture ${PHW}x${height}`);
    noteAll(file, await measure(page));
    if (mode === 'light') await shootWindow(context, page, `x-p8-${scene}-ph-${mode}-screen`, { x: 0, y: 0, width: PHW, height: windowH });
    await shootWindow(context, page, file, { x: 0, y, width: PHW, height });
    await noteLook(page, file, errors);
    await noteSeen(page, file);
    if (errors.length > 0) note(`ERRORS ${file}: ${errors.slice(0, 4).join(' | ').slice(0, 900)}`);
  } finally {
    await context.close();
  }
};

describe('round 9, part 8: plans, tasks and decisions in the window, in Paint', () => {
  for (const scene of SCENES)
    for (const mode of ['light', 'dark'] as const) {
      it(`lap ${scene} ${mode}`, async () => {
        if (!want('lap')) return;
        if (failure !== '') throw new Error(failure);
        await laptop(scene, mode, LAP_H, `p8-${scene}-lap-${mode}`, scene !== 'tasks');
      }, 240_000);
      it(`ph ${scene} ${mode}`, async () => {
        if (!want('ph')) return;
        if (failure !== '') throw new Error(failure);
        await phone(scene, mode);
      }, 240_000);
      it(`fit ${scene} ${mode}`, async () => {
        if (!want('fit') || scene === 'tasks' || scene === 'plan') return;
        if (failure !== '') throw new Error(failure);
        // The height is the one the "lap" test of this scene and mode measured (tests run in order); without one, 470.
        const fitted = FIT_H.get(scene) ?? 470;
        note(`FIT ${scene} ${mode}: window 860 x ${fitted}`);
        if (fitted < LAP_H) await laptop(scene, mode, fitted, `x-p8-${scene}-lap-${mode}-fit`, true);
      }, 240_000);
      it(`side ${scene} ${mode}`, async () => {
        if (!want('side') || scene !== 'tasks') return;
        if (failure !== '') throw new Error(failure);
        await laptop(scene, mode, LAP_H, `x-p8-tasks-lap-${mode}-side`, false);
      }, 240_000);
      it(`kanban ${scene} ${mode}`, async () => {
        if (!want('kanban') || scene !== 'tasks') return;
        if (failure !== '') throw new Error(failure);
        TASKS_VIEW = 'kanban';
        try {
          await laptop(scene, mode, LAP_H, `x-p8-tasks-lap-${mode}-kanban`, true);
        } finally {
          TASKS_VIEW = 'list';
        }
      }, 240_000);
    }
});
