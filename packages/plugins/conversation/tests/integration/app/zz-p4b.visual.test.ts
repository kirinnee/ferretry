/**
 * THROWAWAY (never merged): ROUND 9, PART 4, in PAINT: "Pair with a code. Guard what matters with your passkey."
 *
 * THE REAL APP (the real `App` over the real generated surfaces, served as the app's own test support serves it) over the story's
 * fake machine (`packages/app/tests/integration/fixtures/zz-p4b-scene.tsx`). No kit guard and no kit paper: the app wears
 * Paint by itself from `?style=paint&palette=watercolour&mode=…`.
 *
 *   p4-<scene>-lap-<mode>   the whole window, 860 css wide and at most 620 css tall, WebP with ALPHA outside its rounded corners (14 css px)
 *   p4-<scene>-ph-<mode>    the same state on a phone, 340 css wide, at most 420 css tall, same alpha
 *   x-p4b-…                 SPARES, to look at
 *
 * scenes: pair (a fixed FAKE code and its QR), passkey (the passkey prompt over the Devices page), secret (Settings › Secrets),
 * approve (Rex's chat: its agenda line above the composer).
 *
 * THREE THINGS THE TEST DOES BY HAND, said in FINAL.md: (1) the list is put on "All" by a click, as a person taps it (one row is an
 * agent); (2) on the laptop of the chat scene the Stop button beside the status is made INVISIBLE by ONE CSS line (`NO_STOP`): the
 * ferret waits for an answer, it does not work, and today's app draws Stop there for every ferret that is not stopped; (3) a settings
 * page is SCROLLED by a few css px, never more than 300, to the nearest place where the window's bottom edge falls between two rows
 * (and its top edge cuts nothing): `lapCut`. When no such place exists the picture is SHORTER, cut at that clean line.
 *
 * Proof lines go to `<FY_TRIAL_DIR>/measure.txt`. `FY_SITE_ONLY=lap,ph,pair,…` narrows a run.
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
const want = (...names: string[]): boolean => ONLY.length === 0 || names.some(name => ONLY.includes(name));

const SCENE = resolve(packageRoot, '../../../../../app/tests/integration/fixtures/zz-p4b-scene.tsx');
const PACK = resolve(packageRoot, '../../../../../app/src/theme/packs/style/paint');
const CSS = 'html,body{margin:0}body{padding:0}';

/** The landing page rounds a window picture at 14 css px and adds the shadow itself. */
const RADIUS = 14;
const LAP_W = 860;
const LAP_H = 620;
const PH_W = 340;
const PH_H = 740;
const PH_MAX = 420;
/** The owner's word: no Stop beside the status of a ferret that waits for an answer. TODAY'S APP DRAWS IT on a laptop. */
const NO_STOP = '[data-ferret-stop]{visibility:hidden !important}';
const GROUND: Readonly<Record<Mode, string>> = { light: '#faf5ec', dark: '#14152c' };

interface Scene {
  readonly paths: readonly string[];
  readonly ready: string;
  readonly press: string;
  readonly after: string;
  readonly key: string;
  /** A settings page: scrolled to a clean bottom edge (`lapCut`). A chat or a dialog: not scrolled. */
  readonly scrolled: boolean;
}
const DEVICES: readonly string[] = ['/d/ws/settings/access/devices', '/d/ws/settings/devices'];
const SCENES: Readonly<Record<string, Scene>> = {
  pair: { paths: DEVICES, ready: '[data-add-device-surface]', press: '[data-pair-mint]', after: '[data-pair-qr]', key: '[data-pair-invite]', scrolled: true },
  passkey: { paths: DEVICES, ready: '[data-add-device-surface]', press: '[data-pair-mint]', after: '[data-step-up-dialog]', key: '[data-step-up-dialog]', scrolled: false },
  secret: {
    paths: ['/d/ws/settings/vault/secrets', '/d/ws/settings/secrets'],
    ready: '[data-secret]',
    press: '',
    after: '[data-secret]',
    key: '[data-secret]',
    scrolled: true,
  },
  approve: { paths: ['/d/ws/ferrets/rex/chat'], ready: '[data-composer-send]', press: '', after: '[data-composer-send]', key: '.fy-agenda-number', scrolled: false },
};
const NAMES = Object.keys(SCENES);
const sceneOf = (name: string): Scene => SCENES[name] ?? SCENES.pair ?? ({} as Scene);

let browser: Browser;
let directory = '';
let server: PaintServer | undefined;
let built: Built | undefined;
let failure = '';

beforeAll(async () => {
  browser = await sharedChromium();
  await mkdir(OUT, { recursive: true });
  directory = await mkdtemp(join(tmpdir(), 'ferretry-site-p4b-'));
  try {
    built = await buildScene(packageRoot, join(directory, 'p4b'), SCENE);
    note(`BUILT p4b: ${SCENE}`);
  } catch (error) {
    failure = String(error);
    note(`BUILD FAILED p4b: ${String(error).slice(0, 2400)}`);
  }
  if (built !== undefined)
    server = startPaintServer({ built: [built], pages: { [SCENE]: { css: CSS } }, packFolder: PACK, note });
}, 600_000);

afterAll(async () => {
  if (server !== undefined) note(`SERVED ${server.served()}`);
  server?.stop();
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

/**
 * THE PASSKEY WINDOW'S CLOCK (said in FINAL.md): the Devices card behind the prompt writes "Added Oct 5, 2026, 9:00 AM UTC" in the viewer's
 * own locale format (`viewer-time.ts`: `Intl.DateTimeFormat(undefined, { hour: 'numeric' })`), and the owner's rule is a 24-hour clock.
 * A viewer whose browser keeps time in 24 hours gets "09:00": this window is that viewer's. ONE init script: an `Intl.DateTimeFormat`
 * that is asked for an hour and names no cycle is told `hourCycle: 'h23'`. Nothing of the app is touched; every other window keeps
 * the kit's plain en-US context.
 */
const H23 = `(() => {
  const Orig = Intl.DateTimeFormat;
  function Patched(locales, options) {
    const wants = options !== undefined && options !== null && options.hour !== undefined && options.hour12 === undefined && options.hourCycle === undefined;
    return new Orig(locales, wants ? { ...options, hourCycle: 'h23' } : options);
  }
  Patched.prototype = Orig.prototype;
  Patched.supportedLocalesOf = Orig.supportedLocalesOf.bind(Orig);
  Intl.DateTimeFormat = Patched;
})();`;
const clockContext = async (mode: Mode): Promise<BrowserContext> => {
  const context = await paintContext(browser, { mode, width: LAP_W, height: LAP_H, touch: false });
  await context.addInitScript(H23);
  return context;
};

const block = async (context: BrowserContext, origin: string): Promise<void> => {
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
};

/** Opens one scene of the story and waits until it is still; then (a click on "All" in the list,) the scene's own press, and what it draws. */
const openApp = async (
  context: BrowserContext,
  origin: string,
  mode: Mode,
  name: string,
  all: boolean,
  variant: '' | 'page' = '',
): Promise<{ readonly page: Page; readonly errors: string[] }> => {
  // `page`: the ask's own page in the app (the ask, the owner's answer, a message box), a spare beside the chat.
  const scene =
    variant === 'page'
      ? { ...sceneOf(name), paths: ['/d/ws/agenda/rex/A31'], ready: 'text=Delete the old tokens table', press: '' }
      : sceneOf(name);
  const errors: string[] = [];
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(String(error)));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  for (const candidate of scene.paths) {
    const query = new URLSearchParams({
      e: SCENE,
      theme: `watercolour-${mode}`,
      style: 'paint',
      palette: 'watercolour',
      mode,
      scene: name,
    });
    await page.goto(`${origin}${candidate}?${query}`);
    try {
      await page.waitForSelector(scene.ready, { timeout: 40_000 });
      break;
    } catch {
      note(`PATH ${name}: nothing at ${candidate} in 40 s`);
    }
  }
  try {
    await settled(page, { within: 30_000 });
  } catch (error) {
    note(`SETTLE ${name} ${mode}: ${String(error).slice(0, 240)}`);
    await page.waitForTimeout(1500);
  }
  if (all) {
    // Before the press: a dialog's scrim would take the click.
    const segment = page.locator('.fy-drawer [data-sbar-filter="all"]');
    if ((await segment.count()) > 0) {
      await segment.first().click({ timeout: 10_000 }).catch(() => undefined);
      await page.waitForTimeout(600);
    }
  }
  if (scene.press !== '') {
    const press = page.locator(scene.press).first();
    if ((await press.count()) > 0) {
      await press.click({ timeout: 15_000 }).catch(error => note(`PRESS ${name}: ${String(error).slice(0, 200)}`));
      await page.waitForSelector(scene.after, { timeout: 30_000 }).catch(error => note(`AFTER ${name}: ${String(error).slice(0, 200)}`));
    } else note(`PRESS ${name}: no ${scene.press} on this page`);
  }
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(1000);
  return { page, errors };
};

const measure = (page: Page, key: string): Promise<Record<string, unknown>> =>
  page.evaluate((keySelector: string) => {
    const box = (el: Element | null): string => {
      if (el === null) return '-';
      const b = el.getBoundingClientRect();
      return `${b.width.toFixed(1)}x${b.height.toFixed(1)} at ${b.x.toFixed(1)},${b.y.toFixed(1)} (bottom ${b.bottom.toFixed(1)})`;
    };
    const flat = (words: string): string => words.replace(/\s+/gu, ' ').trim();
    const listBox = document.querySelector('.fy-sbar__list');
    const lb = listBox?.getBoundingClientRect() ?? null;
    const rows = listBox === null ? [] : ([...listBox.querySelectorAll('[data-sbar-row]')] as HTMLElement[]);
    const rowLines = rows.map(li => {
      const b = li.getBoundingClientRect();
      return `"${flat(li.querySelector('.fy-sbar__name')?.textContent ?? '').slice(0, 34)}"${li.querySelector('.fy-sbar__session')?.getAttribute('aria-current') === 'page' ? ' [selected]' : ''}${li.hasAttribute('data-sbar-needs-you') ? ' [needs you]' : ''} y${b.top.toFixed(0)}-${b.bottom.toFixed(0)}${lb !== null && b.bottom > lb.bottom + 0.5 ? ' (CUT)' : ''}`;
    });
    const heads = listBox === null ? [] : [...listBox.querySelectorAll('.fy-sbar__project')];
    const lastUnder = [...heads, ...rows].reduce((lowest, one) => Math.max(lowest, one.getBoundingClientRect().bottom), 0);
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
    const key = document.querySelector(keySelector);
    return {
      window: `${window.innerWidth}x${window.innerHeight}`,
      path: window.location.pathname,
      segments: [...document.querySelectorAll('.fy-sbar__seg')]
        .map(b => `${flat(b.textContent ?? '')}${b.getAttribute('aria-pressed') === 'true' ? '*' : ''}`)
        .join(' | '),
      headings: heads.map(h => `"${flat(h.textContent ?? '')}"`).join(' | '),
      rows: rowLines.join(' | '),
      blankUnder: lb === null ? -1 : lb.bottom - lastUnder,
      badge: [...document.querySelectorAll('.fy-nav__badge')].map(b => flat(b.textContent ?? '')).join(',') || 'none',
      statusLine: flat(document.querySelector('.fy-ferret-statusline')?.textContent ?? '').slice(0, 80),
      stops: `${stopButtons.length} in the page, ${stopButtons.filter(b => b.getBoundingClientRect().width > 0 && getComputedStyle(b).visibility !== 'hidden').length} drawn`,
      main: box(document.querySelector('.fy-main')),
      key: box(key),
      keyText: key === null ? '' : flat(key.innerText ?? '').slice(0, 420),
      bodyHasJev: /jev/iu.test(flat(document.body.innerText ?? '')),
      unanswered: ((window as unknown as { __fakeRequests?: string[] }).__fakeRequests ?? []).slice(-4).join(' | ') || 'nothing',
      fonts: [...bySize].sort((a, b) => a[0] - b[0]).map(([size, count]) => `${size} x${count}`).join(', '),
      smallest: texts.sort((a, b) => a.size - b.size).slice(0, 14).map(one => `${one.size} "${one.words}"`).join(' | '),
    };
  }, key);

/** Writes the PNG, then its WebP twin with ALPHA outside a rounded window (the radius in css px), and two flattened previews. */
const shootWindow = async (
  context: BrowserContext,
  page: Page,
  file: string,
  clip: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
): Promise<void> => {
  // The pairing link under the QR is drawn short: a few signs and an ellipsis (the page text set by the test; nothing else changes).
  await page.evaluate(() => {
    for (const el of Array.from(document.querySelectorAll("[data-pair-invite] *")))
      if (el.children.length === 0 && (el.textContent ?? "").startsWith("https://ferretry.example/pair#v1")) el.textContent = "https://ferretry.example/pair#v1;url=https…";
  });
  await page.waitForTimeout(150);
  const png = await page.screenshot({ clip });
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
      `SIZE ${file} css ${out.w / 2}x${out.h / 2}; ALPHA (0 to 255) corner ${out.corner}, corner far ${out.corner2}, middle ${out.middle}; radius ${RADIUS} css px`,
    );
  } finally {
    await conv.close();
  }
};

const noteAll = async (page: Page, file: string, errors: readonly string[], scene: Scene): Promise<void> => {
  const g = await measure(page, scene.key);
  note(`LOOK ${file}\n  ${await lookReport(page)}`);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  note(
    `PAGE ${file} window ${g.window} at ${g.path}; overflow-x ${overflow}; errors ${errors.length}${errors.length > 0 ? ` :: ${errors.slice(0, 3).join(' | ').slice(0, 500)}` : ''}`,
  );
  note(`LIST ${file}: segments "${g.segments}"; headings ${g.headings}; blank under the last row ${String(g.blankUnder)} css px`);
  note(`ROWS ${file}: ${g.rows}`);
  note(`STATE ${file}: Inbox badge ${g.badge}; status line "${g.statusLine}"; Stop ${g.stops}; the word Jev on the page: ${g.bodyHasJev}; unanswered ${g.unanswered}`);
  note(`KEY ${file}: ${scene.key} ${g.key}; its words: ${g.keyText}`);
  note(`CLOCK ${file}: the times the page writes: ${(await page.evaluate(() => (document.body.innerText.match(/(?:Added|last seen)[^\n·]{0,60}/gu) ?? []).slice(0, 4).join(' | '))) || 'none on screen'}`);
  note(`FONTS ${file}: ${g.fonts}`);
  note(`SMALLEST ${file}: ${g.smallest}`);
};

/** Everything in a column that must not be cut through: text lines and drawn boxes (not the page's own large surfaces). */
const OBSTACLES = `
  const obstacles = (root, fromX) => {
    const out = [];
    if (root === null) return out;
    const area = Math.max(1, window.innerWidth * window.innerHeight * 0.3);
    const alpha = (colour) => {
      const match = /rgba?\\(([^)]+)\\)/.exec(colour);
      if (match === null) return colour === 'transparent' ? 0 : 1;
      const parts = match[1].split(/[ ,/]+/).filter(part => part !== '');
      return parts.length >= 4 ? Number.parseFloat(parts[3] ?? '1') : 1;
    };
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const words = (node.textContent ?? '').replace(/\\s+/gu, ' ').trim();
      if (words === '') continue;
      const el = node.parentElement;
      if (el === null || root.contains(el) === false) continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number.parseFloat(cs.opacity) === 0) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const rect of range.getClientRects())
        if (rect.height > 0.5 && rect.width > 0.5 && rect.left >= fromX - 1)
          out.push({ top: rect.top, bottom: rect.bottom, what: 'text "' + words.slice(0, 22) + '"' });
    }
    for (const el of root.querySelectorAll('*')) {
      const r = el.getBoundingClientRect();
      if (r.height < 2 || r.width < 2 || r.left < fromX - 1 || r.width * r.height >= area) continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number.parseFloat(cs.opacity) === 0) continue;
      const tag = el.tagName.toLowerCase();
      if (tag === 'svg' && el.closest('svg') !== el) continue;
      const line = alpha(cs.borderTopColor) > 0.01 && Number.parseFloat(cs.borderTopWidth) > 0;
      const drawn = alpha(cs.backgroundColor) > 0.01 || cs.backgroundImage !== 'none' || cs.boxShadow !== 'none' || line || tag === 'svg' || tag === 'img';
      if (drawn) out.push({ top: r.top, bottom: r.bottom, what: 'box ' + tag + '.' + String(el.className).slice(0, 24) + ' ' + r.width.toFixed(0) + 'x' + r.height.toFixed(0) });
    }
    return out;
  };
`;

/**
 * THE LAPTOP CUT of a settings page: the smallest scroll (0 to 300 css px) at which the window's bottom edge (y = height) and its top
 * edge (y = 0, or the foot of a sticky header) cut no text line and no drawn box. None: the picture is SHORTER, cut at the lowest
 * clean line of the unscrolled page (the list's own foot included).
 */
const lapCut = (page: Page): Promise<{ readonly scroll: number; readonly height: number; readonly why: string }> =>
  page.evaluate(`(async () => {
    ${OBSTACLES}
    const H = window.innerHeight;
    const drawer = document.querySelector('.fy-drawer');
    const dx = drawer === null ? 0 : drawer.getBoundingClientRect().right;
    let scroller = document.scrollingElement;
    for (const el of document.querySelectorAll('.fy-main, .fy-main *')) {
      if (!(el instanceof HTMLElement) || el.scrollHeight <= el.clientHeight + 2) continue;
      const o = getComputedStyle(el).overflowY;
      if (o === 'auto' || o === 'scroll') scroller = el;
    }
    const set = async y => {
      if (scroller === document.scrollingElement) window.scrollTo(0, y); else scroller.scrollTop = y;
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    };
    await set(0);
    const atZero = obstacles(document.querySelector('.fy-main'), dx);
    await set(80);
    const atEighty = obstacles(document.querySelector('.fy-main'), dx);
    const same = atZero.length === atEighty.length && atZero.every((one, index) => Math.abs(one.top - atEighty[index].top) < 0.5);
    // Sticky things: those that did not move (only trusted when the two lists line up).
    const moving = same ? atZero.filter((one, index) => Math.abs(one.top - atEighty[index].top) >= 0.5) : atZero;
    const still = same ? atZero.filter((one, index) => Math.abs(one.top - atEighty[index].top) < 0.5) : [];
    const topLine = still.some(one => one.top < 200) ? Math.max(0, ...still.filter(one => one.top < 200).map(one => one.bottom)) : 0;
    await set(0);
    const clean = (y, list, shift) => list.every(one => !(one.top - shift < y - 0.5 && one.bottom - shift > y + 0.5));
    let scroll = -1;
    const edge = H - 3;
    for (let s = 0; s <= 300 && scroll < 0; s += 0.5)
      if (clean(edge, moving, s) && clean(topLine, moving, s) && moving.some(one => one.bottom - s > H - 80 && one.bottom - s <= edge + 0.5)) scroll = s;
    if (scroll >= 0 && topLine === 0 && moving.some(one => one.top - scroll < 0.5 && one.bottom - scroll > 0.5)) scroll = -1;
    // The page is left SCROLLED to the place that was found: the picture is shot as the page stands now.
    if (scroll >= 0) await set(scroll);
    const foot = obstacles(drawer, 0);
    let height = H;
    if (scroll < 0) {
      height = 0;
      for (let y = H - 3; y >= H - 260 && height === 0; y -= 0.5) if (clean(y, atZero, 0) && clean(y, foot, 0)) height = y;
      if (height === 0) height = H;
    }
    const under = list => list.filter(one => one.top - (scroll < 0 ? 0 : scroll) < H && one.bottom - (scroll < 0 ? 0 : scroll) > H - 70).slice(-2).map(one => one.what + ' ' + one.top.toFixed(0) + '-' + one.bottom.toFixed(0));
    return { scroll: scroll < 0 ? 0 : scroll, height, why: (scroll >= 0 ? 'scrolled ' + scroll + ' css px: both edges clean' : 'NO clean scroll: shorter, cut at y ' + height) + '; sticky header foot ' + topLine.toFixed(0) + '; last things above the bottom edge: ' + (under(moving).join(' | ') || 'nothing') + '; list foot: ' + (foot.slice(-2).map(one => one.what + ' ' + one.top.toFixed(0) + '-' + one.bottom.toFixed(0)).join(' | ') || 'nothing') };
  })()`) as Promise<{ readonly scroll: number; readonly height: number; readonly why: string }>;

/** THE LAPTOP WINDOW: the whole window, 860 css wide, at most 620 css tall. */
const laptop = async (name: string, mode: Mode, spare: '' | 'closed' | 'page' = ''): Promise<void> => {
  const origin = server?.origin ?? '';
  // The named chat picture has its agenda list OPEN over the messages: that is where an ask shows in a chat.
  const open = name === 'approve' && spare !== 'closed';
  const variant = spare === 'page' ? 'page' : '';
  const scene = sceneOf(name);
  const file = spare === '' ? `p4-${name}-lap-${mode}` : `x-p4b-${name}-lap-${mode}-${spare}`;
  const context = name === 'passkey' ? await clockContext(mode) : await paintContext(browser, { mode, width: LAP_W, height: LAP_H, touch: false });
  try {
    await block(context, origin);
    const { page, errors } = await openApp(context, origin, mode, name, true, variant);
    if (name === 'approve') await page.addStyleTag({ content: NO_STOP });
    if (open) {
      const chip = page.locator('.fy-agenda-number').first();
      if ((await chip.count()) > 0) await chip.click({ timeout: 10_000 }).catch(() => undefined);
      await page.waitForTimeout(900);
    }
    await page.waitForTimeout(400);
    let clip = { x: 0, y: 0, width: LAP_W, height: LAP_H };
    if ((scene.scrolled || variant === 'page') && !open) {
      const cut = await lapCut(page);
      note(`LAP ${file}: ${cut.why}`);
      clip = { x: 0, y: 0, width: LAP_W, height: cut.height };
      await page.waitForTimeout(300);
    }
    await noteAll(page, file, errors, scene);
    await shootWindow(context, page, file, clip);
  } finally {
    await context.close();
  }
};

/**
 * THE PHONE CUT (css px): where the picture starts and ends, at most 420 tall, cut between rows.
 *  pair:    the card's own top down to the foot of the QR plate (the page is not scrolled).
 *  passkey: the dialog and 12 px of air above it, down to the foot of the screen.
 *  secret:  the first secret's card and 8 px of air around it.
 *  approve: the foot of the screen: the agenda line, the message box, the model row.
 */
const phoneClip = (page: Page, name: string, open: boolean): Promise<{ readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly why: string }> =>
  page.evaluate(
    async ({ kind, max }) => {
      const H = window.innerHeight;
      const W = window.innerWidth;
      const rect = selector => document.querySelector(selector)?.getBoundingClientRect() ?? null;
      const settle = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      let top = Math.max(0, H - max);
      let bottom = H;
      let why = 'the foot of the screen';
      if (kind === 'pair') {
        window.scrollTo(0, 0);
        await settle();
        // The row's title "Add a device": the card starts a few px above its box.
        const surface = document.querySelector('[data-add-device-surface]');
        const title = surface === null ? null : [...surface.querySelectorAll('*')].find(el => (el.textContent ?? '').trim() === 'Add a device' && el.children.length <= 2);
        const qr = rect('[data-pair-qr]');
        if (title !== null && qr !== null) {
          // The first "Add a device" on the page is the group's small heading ("ADD A DEVICE"): the picture starts 3 px under it, so no letter of it is cut.
          top = Math.max(0, Math.round(title.getBoundingClientRect().bottom + 3));
          bottom = Math.min(H, Math.round(qr.bottom + 8));
          why = '3 px under the "ADD A DEVICE" heading (the card top) to the foot of the QR plate + 8';
        }
      } else if (kind === 'passkey') {
        const dialog = rect('[data-step-up-dialog]');
        if (dialog !== null) {
          top = Math.max(0, Math.round(dialog.top));
          bottom = Math.min(H, Math.round(dialog.bottom));
          why = 'the passkey dialog itself, edge to edge (the dimmed page around it is not in the picture)';
        }
      } else if (kind === 'secret') {
        const card = document.querySelector('[data-secret]');
        if (card !== null) {
          card.scrollIntoView({ block: 'center' });
          await settle();
          const r = card.getBoundingClientRect();
          top = Math.max(0, Math.round(r.top - 8));
          bottom = Math.min(H, Math.round(r.bottom + 8));
          why = 'the first secret card and 8 px of air around it';
        }
      } else {
        const chip = rect('.fy-agenda-number');
        if (chip !== null) {
          top = Math.max(top, Math.round(chip.top - 12));
          why = 'the foot: the agenda line, the message box, the model row';
          // With the list open: from its own top, so no card of it is cut.
          const sheets = [...document.querySelectorAll('[role="dialog"], [data-agenda-drawer], .fy-agenda-drawer')];
          const sheet = sheets.map(el => el.getBoundingClientRect()).find(r => r.height > 40 && r.bottom <= chip.top + 40 && r.top >= 0);
          if (sheet !== undefined) {
            top = Math.max(H - max, Math.round(sheet.top));
            why = 'the foot: the open agenda list (from its top), the agenda line, the message box, the model row';
          }
        }
      }
      if (bottom - top > max) {
        top = bottom - max;
        why += `; taller than ${max}: the lowest ${max}`;
      }
      return { x: 0, y: top, width: W, height: bottom - top, why };
    },
    { kind: open ? 'foot' : name, max: PH_MAX },
  );

/** THE PHONE: the same state at 340 css wide, at most 420 css tall. */
const phone = async (name: string, mode: Mode, spare: '' | 'closed' | 'page' = ''): Promise<void> => {
  const origin = server?.origin ?? '';
  const open = name === 'approve' && spare !== 'closed';
  const variant = spare === 'page' ? 'page' : '';
  const scene = sceneOf(name);
  const file = spare === '' ? `p4-${name}-ph-${mode}` : `x-p4b-${name}-ph-${mode}-${spare}`;
  const context = await paintContext(browser, { mode, width: PH_W, height: PH_H, touch: true });
  try {
    await block(context, origin);
    const { page, errors } = await openApp(context, origin, mode, name, false, variant);
    if (mode === 'light' && !open) await shootWindow(context, page, `x-p4b-${name}-ph-${mode}-screen`, { x: 0, y: 0, width: PH_W, height: PH_H });
    if (open) {
      const chip = page.locator('.fy-agenda-number').first();
      if ((await chip.count()) > 0) await chip.click({ timeout: 10_000 }).catch(() => undefined);
      await page.waitForTimeout(900);
    }
    const clip = await phoneClip(page, name, open);
    note(`PHONE ${file}: cut at y ${clip.y.toFixed(1)}, ${clip.why}; picture ${clip.height.toFixed(1)} css tall`);
    await noteAll(page, file, errors, scene);
    await shootWindow(context, page, file, clip);
  } finally {
    await context.close();
  }
};

describe('round 9, part 4: pair with a code, guard with your passkey', () => {
  for (const name of NAMES)
    for (const mode of ['light', 'dark'] as const) {
      it(`lap ${name} ${mode}`, async () => {
        if (!want('lap', name)) return;
        if (failure !== '') throw new Error(failure);
        await laptop(name, mode);
      }, 240_000);
    }
  for (const name of NAMES)
    for (const mode of ['light', 'dark'] as const) {
      it(`ph ${name} ${mode}`, async () => {
        if (!want('ph', name)) return;
        if (failure !== '') throw new Error(failure);
        await phone(name, mode);
      }, 240_000);
    }
  it('spares approve open light', async () => {
    if (!want('spares', 'approve')) return;
    if (failure !== '') throw new Error(failure);
    await laptop('approve', 'light', 'closed');
    await laptop('approve', 'light', 'page');
    await phone('approve', 'light', 'closed');
    await phone('approve', 'light', 'page');
  }, 240_000);
});
