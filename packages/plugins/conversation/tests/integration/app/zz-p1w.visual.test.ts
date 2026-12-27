/**
 * THROWAWAY (never merged): ROUND 8, THE BIG WINDOW AGAIN, in PAINT.
 *
 * THE REAL APP (the real `App` over the real generated surfaces, served as the app's own test support serves it) over the story's fake
 * machine (`packages/app/tests/integration/fixtures/zz-p1w-scene.tsx`: six different ferrets of two projects, the round-7 chat).
 * No kit guard and no kit paper: the app wears Paint by itself from `?style=paint&palette=watercolour&mode=…`.
 *
 *   p1w-<claude|codex>-lap-<mode>     the whole window, 860 x 620, WebP with ALPHA outside its rounded corners (14 css px), no ground
 *   p1w-<claude|codex>-ph-<mode>      the phone chat screen at 340 css wide, from a row border to the foot, at most 420 css tall, same alpha
 *   x-p1w-<who>-lap-<mode>-full       a SPARE: the list with twelve rows (login 7, website 5), to see the column filled
 *   x-p1w-<who>-ph-whole-<mode>       a SPARE: the whole phone screen, to look at
 *   prev-light-… / prev-dark-…        the same picture flattened over the page's light / dark colour, only to LOOK at
 *
 * TWO THINGS THE TEST DOES BY HAND, said in FINAL.md: (1) the list is put on "All" by a click, as a person taps it (one row is an
 * agent); (2) on the laptop the Stop button beside "Your turn" is made INVISIBLE by ONE CSS line (`NO_STOP`: visibility hidden, so its
 * box stays and the head keeps the two lines the app draws): today's app draws Stop there for every running ferret (`FerretLifecycle`:
 * stoppable = !compact && state !== 'stopped'), and the owner's word is no Stop.
 *
 * Proof lines go to `<FY_TRIAL_DIR>/measure.txt`. `FY_SITE_ONLY=lap,ph,full` narrows a run.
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

const SCENE = resolve(packageRoot, '../../../../../app/tests/integration/fixtures/zz-p1w-scene.tsx');
const PACK = resolve(packageRoot, '../../../../../app/src/theme/packs/style/paint');
const CSS = 'html,body{margin:0}body{padding:0}';

/** The landing page rounds a window picture at 14 css px (`stage.css`: `.winw img { border-radius: 14px }`) and adds the shadow itself. */
const RADIUS = 14;
const LAP_W = 860;
const LAP_H = 620;
const PH_W = 340;
const PH_H = 740;
const PH_MAX = 420;
/** The owner's word for the head of the chat: "Your turn" only. TODAY'S APP DRAWS STOP beside it on a laptop (see the head of this file). */
const NO_STOP = '[data-ferret-stop]{visibility:hidden !important}';
const HARNESS = ['claude', 'codex'] as const;
type Who = (typeof HARNESS)[number];
const GROUND: Readonly<Record<Mode, string>> = { light: '#faf5ec', dark: '#14152c' };

let browser: Browser;
let directory = '';
let server: PaintServer | undefined;
let built: Built | undefined;
let failure = '';

beforeAll(async () => {
  browser = await sharedChromium();
  await mkdir(OUT, { recursive: true });
  directory = await mkdtemp(join(tmpdir(), 'ferretry-site-p1w8-'));
  try {
    built = await buildScene(packageRoot, join(directory, 'p1w'), SCENE);
    note(`BUILT p1w: ${SCENE}`);
  } catch (error) {
    failure = String(error);
    note(`BUILD FAILED p1w: ${String(error).slice(0, 2400)}`);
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
  readonly listHolds: string;
  readonly segments: string;
  readonly heads: readonly Row[];
  readonly listBox: Box | null;
  readonly listRows: readonly (Row & {
    readonly bottom: number;
    readonly whole: boolean;
    readonly mark: string;
    readonly active: boolean;
  })[];
  readonly blankUnder: number;
  readonly statusLine: string;
  readonly stops: number;
  readonly stopHidden: number;
  readonly main: Box | null;
  readonly scroller: Box | null;
  readonly content: Box | null;
  readonly overflow: number;
  readonly rows: readonly Row[];
  readonly send: Box | null;
  readonly composerText: string;
  readonly fonts: string;
  readonly smallest: string;
}

const fmt = (b: Box | null): string => (b === null ? '-' : `${b.w.toFixed(1)}x${b.h.toFixed(1)} at ${b.x.toFixed(1)},${b.y.toFixed(1)} (right ${(b.x + b.w).toFixed(1)}, bottom ${(b.y + b.h).toFixed(1)})`);

const measure = (page: Page): Promise<Measured> =>
  page.evaluate(() => {
    const box = (el: Element | null): Box | null => {
      if (el === null) return null;
      const b = el.getBoundingClientRect();
      return { x: b.left, y: b.top, w: b.width, h: b.height };
    };
    const flat = (words: string): string => words.replace(/\s+/gu, ' ').trim();
    const drawer = document.querySelector('.fy-drawer');
    const main = document.querySelector('.fy-main');
    const content = document.querySelector('.fy-transcript-content');
    const scroller = content?.closest('.fy-transcript') ?? content?.parentElement ?? null;
    const send = document.querySelector('[data-composer-send]');
    const listBox = document.querySelector('.fy-sbar__list');
    const lb = listBox?.getBoundingClientRect() ?? null;
    const listRows =
      listBox === null
        ? []
        : ([...listBox.querySelectorAll('[data-sbar-row]')] as HTMLElement[]).map(li => {
            const link = li.querySelector('.fy-sbar__session');
            const b = li.getBoundingClientRect();
            return {
              text: flat(link?.querySelector('.fy-sbar__name')?.textContent ?? '').slice(0, 60),
              x: b.left,
              y: b.top,
              w: b.width,
              h: b.height,
              bottom: b.bottom,
              whole: lb !== null && b.top >= lb.top - 0.5 && b.bottom <= lb.bottom + 0.5,
              mark: li.querySelector('[role="img"]')?.getAttribute('title') ?? '',
              active: link?.getAttribute('aria-current') === 'page',
            };
          });
    const heads =
      listBox === null
        ? []
        : ([...listBox.querySelectorAll('.fy-sbar__project')] as HTMLElement[]).map(h => {
            const b = h.getBoundingClientRect();
            return { text: flat(h.textContent ?? ''), x: b.left, y: b.top, w: b.width, h: b.height };
          });
    const lastUnder = [...heads, ...listRows].reduce((lowest, one) => Math.max(lowest, one.y + one.h), 0);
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
      texts.push({ size: Number.parseFloat(cs.fontSize), words: words.slice(0, 34) });
    }
    const bySize = new Map<number, number>();
    for (const one of texts) bySize.set(one.size, (bySize.get(one.size) ?? 0) + 1);
    const stopButtons = [...document.querySelectorAll('[data-ferret-stop]')] as HTMLElement[];
    return {
      window: [window.innerWidth, window.innerHeight],
      axes: `${document.documentElement.dataset.style ?? '-'}/${document.documentElement.dataset.palette ?? '-'}/${document.documentElement.dataset.mode ?? '-'}`,
      drawerClass: drawer?.className ?? '',
      listHolds: document.querySelector('.fy-drawer__list')?.getAttribute('data-holds') ?? '',
      segments: [...document.querySelectorAll('.fy-sbar__seg')]
        .map(b => `${flat(b.textContent ?? '')}${b.getAttribute('aria-pressed') === 'true' ? '*' : ''}`)
        .join(' | '),
      heads,
      listBox: box(listBox),
      listRows,
      blankUnder: lb === null ? -1 : lb.bottom - lastUnder,
      statusLine: flat(document.querySelector('.fy-ferret-statusline')?.textContent ?? '').slice(0, 120),
      stops: stopButtons.filter(
        b => b.getBoundingClientRect().width > 0 && getComputedStyle(b).visibility !== 'hidden',
      ).length,
      stopHidden: stopButtons.length,
      main: box(main),
      scroller: box(scroller),
      content: box(content),
      overflow: scroller === null ? 0 : scroller.scrollHeight - scroller.clientHeight,
      rows:
        content === null
          ? []
          : ([...content.querySelectorAll('.fy-message, .fy-transcript-piece')] as HTMLElement[])
              .filter(el => el.querySelector('.fy-message, .fy-transcript-piece') === null)
              .map(el => ({ text: `${el.className.toString().split(' ')[0] ?? ''}:${flat(el.textContent ?? '').slice(0, 26)}`, ...(box(el) as Box) })),
      send: box(send),
      composerText: flat(send?.closest('form')?.innerText ?? '').slice(0, 200),
      fonts: [...bySize].sort((a, b) => a[0] - b[0]).map(([size, count]) => `${size} x${count}`).join(', '),
      smallest: texts.sort((a, b) => a.size - b.size).slice(0, 20).map(one => `${one.size} "${one.words}"`).join(' | '),
    };
  });

const block = async (context: BrowserContext, origin: string): Promise<void> => {
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
};

/** Opens the story's ferret page and waits until it is still. `openTools`: the folded tools group is opened, as a person opens it. */
const openApp = async (
  context: BrowserContext,
  origin: string,
  mode: Mode,
  who: Who,
  more: Readonly<Record<string, string>> = {},
  openTools = true,
): Promise<{ readonly page: Page; readonly errors: string[] }> => {
  const errors: string[] = [];
  const page = await context.newPage();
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
    who,
    ...more,
  });
  await page.goto(`${origin}/d/ws/ferrets/${who === 'codex' ? 'mika' : 'kai'}/chat?${query}`);
  await page.waitForSelector('[data-composer-send]', { timeout: 150_000 });
  try {
    await settled(page, { within: 30_000 });
  } catch (error) {
    note(`SETTLE ${who} ${mode}: ${String(error).slice(0, 240)}`);
    await page.waitForTimeout(1500);
  }
  if (openTools) {
    const group = page.locator('.fy-transcript button[aria-expanded="false"]').filter({ hasText: /tools/u });
    const folded = await group.count();
    if (folded > 0) await group.first().click();
  }
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(900);
  note(`OPEN ${who} ${mode} ${JSON.stringify(more)}: tools opened ${openTools}`);
  return { page, errors };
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
        const corner = a(0, 0);
        const corner2 = a(w - 1, h - 1);
        const edge = a(0, Math.floor(h / 2));
        const middle = a(Math.floor(w / 2), Math.floor(h / 2));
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
          corner,
          corner2,
          edge,
          middle,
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
      `SIZE ${file} css ${out.w / 2}x${out.h / 2} png ${out.w}x${out.h} webp ${out.webp.length} B; ALPHA (0 to 255) corner ${out.corner}, corner far ${out.corner2}, left edge mid ${out.edge}, middle ${out.middle}; radius ${RADIUS} css px`,
    );
  } finally {
    await conv.close();
  }
};

const noteLook = async (page: Page, file: string, errors: readonly string[]): Promise<void> => {
  note(`LOOK ${file}\n  ${await lookReport(page)}`);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  note(
    `PAGE ${file} window ${await page.evaluate(() => `${window.innerWidth}x${window.innerHeight}`)} overflow-x ${overflow} errors ${errors.length}${errors.length > 0 ? ` :: ${errors.slice(0, 3).join(' | ').slice(0, 500)}` : ''}`,
  );
};

const noteList = (file: string, g: Measured): void => {
  note(`LIST ${file}: segments "${g.segments}"; list box ${fmt(g.listBox)}; blank under the last row ${g.blankUnder.toFixed(1)} css px`);
  note(`HEADS ${file}: ${g.heads.map(h => `"${h.text}" y${h.y.toFixed(1)} h${h.h.toFixed(1)}`).join(' | ')}`);
  note(
    `ROWS ${file}: ${g.listRows.map(row => `"${row.text}" ${row.active ? '[selected] ' : ''}${row.mark} y${row.y.toFixed(1)} h${row.h.toFixed(1)}${row.whole ? '' : ' (CUT)'}`).join(' | ')}`,
  );
  note(
    `HEAD ${file}: status line "${g.statusLine}"; Stop buttons in the page ${g.stopHidden}, drawn ${g.stops}; chat column ${fmt(g.main)}; transcript ${fmt(g.scroller)}, overflow ${g.overflow}; send ${fmt(g.send)}; composer "${g.composerText}"`,
  );
  note(`FONTS ${file}: ${g.fonts}`);
  note(`SMALLEST ${file}: ${g.smallest}`);
};

/** THE LAPTOP WINDOW: the whole window at LAP_W x LAP_H, the list on "All" (a click), the Stop button hidden (one CSS line). */
const laptop = async (who: Who, mode: Mode, rows: 'six' | 'full'): Promise<void> => {
  const origin = server?.origin ?? '';
  const file = rows === 'full' ? `x-p1w-${who}-lap-${mode}-full` : `p1w-${who}-lap-${mode}`;
  const context = await paintContext(browser, { mode, width: LAP_W, height: LAP_H, touch: false });
  try {
    await block(context, origin);
    const { page, errors } = await openApp(context, origin, mode, who, rows === 'full' ? { rows: 'full' } : {});
    const all = page.locator('.fy-drawer [data-sbar-filter="all"]');
    const segments = await all.count();
    if (segments > 0) {
      await all.first().click();
      await page.waitForTimeout(800);
    }
    await page.addStyleTag({ content: NO_STOP });
    await page.waitForTimeout(400);
    note(`LAP ${file}: "All" segment found ${segments}, clicked ${segments > 0}; drawer "${(await measure(page)).drawerClass}"; Stop made invisible by one CSS line (its box stays)`);
    const g = await measure(page);
    noteList(file, g);
    await shootWindow(context, page, file, { x: 0, y: 0, width: LAP_W, height: LAP_H });
    await noteLook(page, file, errors);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

/** Where the phone picture is cut: a ROW border (the top of a chat row) inside the last `max` css px, with no text, no drawn box and no icon cut through. */
const phoneCut = (page: Page, max: number): Promise<{ readonly cut: number; readonly why: string; readonly height: number; readonly lines: readonly string[] }> =>
  page.evaluate((limitOf: number) => {
    const content = document.querySelector('.fy-transcript-content');
    const scroller = content?.closest('.fy-transcript') ?? null;
    const bottom = window.innerHeight;
    let limit = Math.max(0, bottom - limitOf);
    let raised = false;
    if (scroller !== null && scroller.getBoundingClientRect().top > limit) {
      limit = Math.ceil(scroller.getBoundingClientRect().top);
      raised = true;
    }
    if (content === null) return { cut: limit, why: 'no transcript content on this page', height: bottom - limit, lines: [] };
    interface R {
      readonly top: number;
      readonly bottom: number;
      readonly what: string;
    }
    const alpha = (colour: string): number => {
      const match = /rgba?\(([^)]+)\)/u.exec(colour);
      if (match === null) return colour === 'transparent' ? 0 : 1;
      const parts = (match[1] ?? '').split(/[ ,/]+/u).filter(part => part !== '');
      return parts.length >= 4 ? Number.parseFloat(parts[3] ?? '1') : 1;
    };
    const texts: R[] = [];
    const deco: R[] = [];
    const leaves: R[] = [];
    const leafSelector = '.fy-message, [data-transcript-kind], .fy-transcript-piece';
    const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const words = (node.textContent ?? '').replace(/\s+/gu, ' ').trim();
      if (words === '') continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const rect of range.getClientRects())
        if (rect.height > 0.5 && rect.width > 0.5) texts.push({ top: rect.top, bottom: rect.bottom, what: `text "${words.slice(0, 26)}"` });
    }
    for (const el of [content, ...content.querySelectorAll('*')] as HTMLElement[]) {
      if (el === content) continue;
      const r = el.getBoundingClientRect();
      if (r.height < 0.5 || r.width < 0.5) continue;
      const cs = getComputedStyle(el);
      const name = `${el.tagName.toLowerCase()}.${el.className.toString().slice(0, 28)}`;
      if (
        alpha(cs.backgroundColor) > 0.01 ||
        cs.backgroundImage !== 'none' ||
        cs.boxShadow !== 'none' ||
        (Number.parseFloat(cs.borderTopWidth) > 0 && alpha(cs.borderTopColor) > 0.01) ||
        (Number.parseFloat(cs.borderBottomWidth) > 0 && alpha(cs.borderBottomColor) > 0.01) ||
        el.tagName.toLowerCase() === 'svg' ||
        el.tagName.toLowerCase() === 'img'
      )
        deco.push({ top: r.top, bottom: r.bottom, what: `box ${name}` });
      if (el.matches(leafSelector) && el.querySelector(leafSelector) === null)
        leaves.push({ top: r.top, bottom: r.bottom, what: `leaf ${name} ${Math.round(r.height)}` });
    }
    const obstacles = [...texts, ...deco].filter(one => one.bottom > limit + 0.5 && one.top < bottom);
    const straddle = (y: number): R[] => obstacles.filter(one => one.top < y - 0.5 && one.bottom > y + 0.5);
    const clean = (y: number): boolean => straddle(y).length === 0;
    const lines = (xs: readonly number[]): number[] =>
      [...new Set(xs.map(x => Math.ceil(x * 2) / 2))].sort((a, b) => a - b).filter(y => y > limit);
    const phases = [
      lines(leaves.map(one => one.top)),
      lines([...leaves, ...texts].map(one => one.top)),
      lines([...leaves, ...texts, ...deco, ...obstacles].map(one => one.top)),
    ];
    let cut = limit;
    let why = 'NOTHING CLEAN: the limit itself';
    if (raised && clean(limit)) why = 'the top of the transcript (it is shorter than the picture)';
    else if (!raised) {
      outer: for (const [index, ys] of phases.entries()) {
        for (const y of ys) {
          if (clean(y)) {
            cut = y;
            why = `phase ${index + 1} (1 = the top of a chat row)`;
            break outer;
          }
        }
      }
    }
    return {
      cut,
      why,
      height: bottom - cut,
      lines: [
        `limit ${limit}${raised ? ' (raised to the transcript top)' : ''}; cut at ${cut}: ${why}; picture ${bottom - cut} css tall`,
        `LEAVES: ${leaves.map(one => `${one.what} y${one.top.toFixed(1)}-${one.bottom.toFixed(1)}`).join(' | ')}`,
        `AT THE LIMIT: ${straddle(limit).slice(0, 6).map(one => `${one.what} y${one.top.toFixed(1)}-${one.bottom.toFixed(1)}`).join(' | ') || 'nothing'}`,
        `BELOW THE CUT: ${leaves.filter(one => one.top >= cut - 0.5).map(one => `${one.what} y${one.top.toFixed(1)}-${one.bottom.toFixed(1)}`).join(' | ')}`,
        `STRADDLING THE CUT: ${straddle(cut).slice(0, 6).map(one => one.what).join(' | ') || 'nothing'}`,
      ],
    };
  }, max);

/** THE PHONE CHAT SCREEN at PH_W css wide: from a row border down to the foot of the screen, at most PH_MAX css tall. */
const phone = async (who: Who, mode: Mode): Promise<void> => {
  const origin = server?.origin ?? '';
  const file = `p1w-${who}-ph-${mode}`;
  const context = await paintContext(browser, { mode, width: PH_W, height: PH_H, touch: true });
  try {
    await block(context, origin);
    // The tools group stays FOLDED on the phone (its three open rows do not fit in 420 css px with the message box).
    const { page, errors } = await openApp(context, origin, mode, who, {}, false);
    const cut = await phoneCut(page, PH_MAX);
    for (const line of cut.lines) note(`PHONE ${file}: ${line}`);
    const g = await measure(page);
    note(
      `PHONE ${file}: window ${g.window.join('x')}; drawer "${g.drawerClass}"; status line "${g.statusLine}"; Stop drawn ${g.stops}; segments "${g.segments}"; transcript ${fmt(g.scroller)}, its content ${fmt(g.content)}, overflow ${g.overflow}; send ${fmt(g.send)}; composer "${g.composerText}"`,
    );
    note(`ROWS ${file}: ${g.rows.map(row => `${row.text.slice(0, 30)} y${row.y.toFixed(1)} h${row.h.toFixed(1)}`).join(' | ')}`);
    note(`FONTS ${file}: ${g.fonts}`);
    note(`SMALLEST ${file}: ${g.smallest}`);
    if (who === 'claude' || who === 'codex') {
      if (mode === 'light') await shootWindow(context, page, `x-p1w-${who}-ph-whole-${mode}`, { x: 0, y: 0, width: PH_W, height: PH_H });
    }
    await shootWindow(context, page, file, { x: 0, y: cut.cut, width: PH_W, height: cut.height });
    await noteLook(page, file, errors);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

describe('round 8: the big window again in Paint', () => {
  for (const who of HARNESS)
    for (const mode of ['light', 'dark'] as const) {
      it(`lap ${who} ${mode}`, async () => {
        if (!want('lap')) return;
        if (failure !== '') throw new Error(failure);
        await laptop(who, mode, 'six');
      }, 240_000);
      it(`ph ${who} ${mode}`, async () => {
        if (!want('ph')) return;
        if (failure !== '') throw new Error(failure);
        await phone(who, mode);
      }, 240_000);
      it(`full ${who} ${mode}`, async () => {
        if (!want('full')) return;
        if (failure !== '') throw new Error(failure);
        await laptop(who, mode, 'full');
      }, 240_000);
    }
});
