/**
 * THROWAWAY (never merged): ROUND 9, PART 7 "Skills, MCP servers and tools, in one link", in PAINT, in the big window.
 *
 * THE REAL APP (the real `App` over the real generated surfaces) over the story's fake machine (`zz-p7e-scene.tsx`), wearing Paint by
 * itself from `?style=paint&palette=watercolour&mode=…`.
 *
 *   p7-<make|open|files|keys>-lap-<mode>   the whole window, 860 x 620, the list on the left, WebP with ALPHA outside its rounded corners
 *   p7-<make|open|files|keys>-ph-<mode>    the same state on a phone at 340 css wide, from a block's top edge, at most 420 css tall
 *   x-p7e-…                                SPARES to look at; x-sheet-<lap|ph>-<mode>.jpg a contact sheet of every shot of one run
 *   prev-light-… / prev-dark-…             flattened over the page's light / dark colour, only to LOOK at
 *
 * SAID IN FINAL.md: (1) the page's clock is HELD at Thursday Oct 29 2026 10:00 by the test (`page.clock.setFixedTime`: Date.now is fixed,
 * every timer still runs); (2) the page's locale is en-GB, so the one clock the app writes in the page's own words reads 24-hour;
 * (3) the install review sheet (open, files, keys) is the app's real `PublicReview`, MOUNTED over the real window by the scene;
 * (4) a count of 30 in the repo's own fake machine's answers is answered as 3 for the Inbox badge (the scene lists every change).
 *
 * Proof lines go to `<FY_TRIAL_DIR>/measure.txt`. `FY_SITE_ONLY=lap,ph` narrows a run.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { appendFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { settled, sharedChromium } from '@ferretry/app/testing/browser';
import { buildScene, lookReport, type Built, type Mode, type PaintServer, startPaintServer } from './zz-paint-kit.ts';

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

const SCENE = resolve(packageRoot, '../../../../../app/tests/integration/fixtures/zz-p7e-scene.tsx');
const PACK = resolve(packageRoot, '../../../../../app/src/theme/packs/style/paint');
const CSS = 'html,body{margin:0}body{padding:0}';

/** The landing page rounds a window picture at 14 css px (`stage.css`: `.winw img { border-radius: 14px }`) and adds the shadow itself. */
const RADIUS = 14;
const LAP = { width: 860, height: 620 };
const PH = { width: 340, height: 740, max: 420 };
/** Thursday Oct 29 2026, 10:00 in the story's clock. */
const FIXED_NOW = Date.UTC(2026, 9, 29, 10, 0, 0);
/** The one clock the app writes in the page's own words ("Review ends at …") reads 24-hour in this locale. */
const LOCALE = 'en-GB';
const GROUND: Readonly<Record<Mode, string>> = { light: '#faf5ec', dark: '#14152c' };

type Device = 'lap' | 'ph';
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
  directory = await mkdtemp(join(tmpdir(), 'ferretry-site-p7e-'));
  try {
    built = await buildScene(packageRoot, join(directory, 'p7e'), SCENE);
    note(`BUILT p7e: ${SCENE}`);
  } catch (error) {
    failure = String(error);
    note(`BUILD FAILED p7e: ${String(error).slice(0, 2400)}`);
  }
  if (built !== undefined)
    server = startPaintServer({ built: [built], pages: { [SCENE]: { css: CSS } }, packFolder: PACK, note });
}, 600_000);

afterAll(async () => {
  if (server !== undefined) note(`SERVED ${server.served()}`);
  server?.stop();
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const calm = async (page: Page): Promise<void> => {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(900);
};

const block = async (context: BrowserContext, origin: string): Promise<void> => {
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
};

interface Opened {
  readonly context: BrowserContext;
  readonly page: Page;
  readonly errors: string[];
}

/** Opens Sharing › My registries on one device, the clock held at the story's morning. `review` mounts the install review sheet. */
const open = async (mode: Mode, device: Device, review = ''): Promise<Opened> => {
  const origin = server?.origin ?? '';
  const errors: string[] = [];
  const context = await browser.newContext({
    viewport: device === 'lap' ? { width: LAP.width, height: LAP.height } : { width: PH.width, height: PH.height },
    colorScheme: mode,
    deviceScaleFactor: 2,
    locale: LOCALE,
    timezoneId: 'UTC',
    ...(device === 'ph' ? { hasTouch: true, isMobile: true } : {}),
  });
  await block(context, origin);
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'share', { value: async () => undefined, configurable: true });
  });
  const page = await context.newPage();
  // The story's morning. When this browser tool has no clock to hold, the real one runs and the line below says so.
  let clock = 'the real clock ran';
  try {
    await page.clock.setFixedTime(new Date(FIXED_NOW));
    clock = `held at ${new Date(FIXED_NOW).toISOString()}`;
  } catch (error) {
    clock = `NOT held: ${String(error).slice(0, 160)}`;
  }
  note(`CLOCK ${device} ${mode} ${review === '' ? 'page' : review}: ${clock}`);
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
    ...(review === '' ? {} : { review }),
  });
  await page.goto(`${origin}/d/ws/sharing/registries?${query}`);
  return { context, page, errors };
};

/** Writes the PNG, then its WebP twin with ALPHA outside a rounded window (the radius in css px), and two flattened previews. */
/** The last picture's rectangle (css px of the viewport): what the letter-size check looks inside. */
let lastClip: Clip | undefined;

const shoot = async (context: BrowserContext, page: Page, file: string, clip: Clip): Promise<void> => {
  lastClip = clip;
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
      `SIZE ${file} css ${out.w / 2}x${out.h / 2} webp ${out.webp.length} B; ALPHA (0 to 255) corner ${out.corner}, corner far ${out.corner2}, left edge mid ${out.edge}, middle ${out.middle}`,
    );
  } finally {
    await conv.close();
  }
};

/** What the page says about itself: the look, the errors, the list, the badge, the sheet, the machine's unanswered paths. */
const proof = async (page: Page, file: string, errors: readonly string[]): Promise<void> => {
  note(`LOOK ${file}\n  ${await lookReport(page)}`);
  const facts = await page.evaluate(() => {
    const flat = (words: string): string => words.replace(/\s+/gu, ' ').trim();
    const box = (el: Element | null): string => {
      if (el === null) return '-';
      const b = el.getBoundingClientRect();
      return `${b.width.toFixed(0)}x${b.height.toFixed(0)} at ${b.left.toFixed(0)},${b.top.toFixed(0)}`;
    };
    const w = window as unknown as {
      __fakeRequests?: string[];
      __renumbered?: string[];
      __shapeErrors?: string[];
      __seenRequests?: string[];
    };
    const sheet = document.querySelector('[data-registry-sheet]');
    const body = document.querySelector('[data-registry-sheet-body]');
    const texts: { size: number; words: string }[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const words = flat(node.textContent ?? '');
      const el = node.parentElement;
      if (words === '' || el === null) continue;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (cs.display === 'none' || cs.visibility === 'hidden' || r.width === 0 || r.height === 0) continue;
      if (r.bottom <= 0 || r.top >= window.innerHeight) continue;
      texts.push({ size: Number.parseFloat(cs.fontSize), words: words.slice(0, 30) });
    }
    return {
      window: `${window.innerWidth}x${window.innerHeight}`,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      segments: [...document.querySelectorAll('.fy-sbar__seg')].map(b => flat(b.textContent ?? '')).join(' | '),
      rows: [...document.querySelectorAll('.fy-sbar__list [data-sbar-row]')]
        .map(li => flat(li.textContent ?? '').slice(0, 44))
        .join(' | '),
      nav: [...document.querySelectorAll('.fy-nav__item')].map(b => flat(b.textContent ?? '')).join(' | '),
      badge: [...document.querySelectorAll('.fy-nav__item [data-count], .fy-nav__item .fy-nav__count, .fy-nav__count')]
        .map(b => flat(b.textContent ?? ''))
        .join(' | '),
      sheet: `${sheet?.getAttribute('data-registry-sheet') ?? '-'} ${box(sheet)} body ${box(body)} scrollTop ${body instanceof HTMLElement ? Math.round(body.scrollTop) : '-'}`,
      words: flat(document.body.innerText).slice(0, 1800),
      surface: box(document.querySelector('[data-registries-surface]')),
      marks: [
        '[data-registries-list]',
        '[data-registries-empty]',
        '[data-sharing-off]',
        '[data-registry-failure]',
        '[data-registry-sheet]',
        '[data-registry-confirm]',
        '.fy-drawer',
        '.fy-sbar__list',
      ]
        .filter(what => document.querySelector(what) !== null)
        .join(' '),
      unanswered: (w.__fakeRequests ?? []).slice(0, 30),
      renumbered: (w.__renumbered ?? []).slice(0, 20),
      shapes: (w.__shapeErrors ?? []).slice(0, 4),
      asked: [...new Set((w.__seenRequests ?? []).filter(one => /regist|link|sharing|secret/iu.test(one)))].slice(0, 24),
      everyPath: [...new Set(w.__seenRequests ?? [])].slice(0, 90),
      smallest: texts.sort((a, b) => a.size - b.size).slice(0, 24).map(one => `${one.size} "${one.words}"`).join(' | '),
    };
  });
  note(
    `PAGE ${file} window ${facts.window} overflow-x ${facts.overflow} errors ${errors.length}${errors.length > 0 ? ` :: ${errors.slice(0, 3).join(' | ').slice(0, 700)}` : ''}`,
  );
  note(`LIST ${file}: segments "${facts.segments}"; rows: ${facts.rows}`);
  note(`NAV ${file}: places "${facts.nav}"; badge "${facts.badge}"`);
  note(`SHEET ${file}: ${facts.sheet}; surface ${facts.surface}; marks on the page: ${facts.marks}`);
  note(`WORDS ${file}: ${facts.words}`);
  note(`MACHINE ${file}: unanswered ${JSON.stringify(facts.unanswered)}; counts answered as 3 ${JSON.stringify(facts.renumbered)}; shapes not read ${JSON.stringify(facts.shapes).slice(0, 900)}; catalog paths asked ${JSON.stringify(facts.asked)}; every path ${JSON.stringify(facts.everyPath).slice(0, 1500)}`);
  note(`SMALLEST ${file}: ${facts.smallest}`);
  if (lastClip !== undefined) {
    // Only what the PICTURE holds: text inside an open sheet whose middle point really shows that text (not scrolled out, not under the title).
    const inside = await page.evaluate((c: Clip) => {
      const under: string[] = [];
      let smallest = 99;
      let seen = 0;
      for (const el of Array.from(document.querySelectorAll('[data-bottom-sheet] *'))) {
        const own = Array.from(el.childNodes)
          .filter(node => node.nodeType === 3)
          .map(node => node.textContent ?? '')
          .join(' ')
          .replace(/\s+/gu, ' ')
          .trim();
        if (own === '') continue;
        const b = el.getBoundingClientRect();
        if (b.width < 2 || b.height < 2) continue;
        if (b.right <= c.x || b.left >= c.x + c.width || b.bottom <= c.y || b.top >= c.y + c.height) continue;
        const mx = Math.min(Math.max(b.left + Math.min(b.width / 2, 12), c.x + 1), c.x + c.width - 1);
        const my = Math.min(Math.max(b.top + b.height / 2, c.y + 1), c.y + c.height - 1);
        const hit = document.elementFromPoint(mx, my);
        if (hit === null || !(el.contains(hit) || hit.contains(el))) continue;
        const size = Number.parseFloat(getComputedStyle(el).fontSize);
        seen += 1;
        smallest = Math.min(smallest, size);
        if (size < 14) under.push(`${Math.round(size * 2) / 2} "${own.slice(0, 40)}"`);
      }
      return { seen, smallest, under: under.slice(0, 20) };
    }, lastClip);
    note(`INPICTURE ${file}: ${inside.seen} texts, smallest ${inside.smallest} px; under 14: ${inside.under.join(' | ') || 'none'}`);
  }
};

/** Waits for `selector`. When it does not come, the page is shot and described all the same, then the error is thrown. */
const settle = async (page: Page, context: BrowserContext, selector: string, what: string, errors: readonly string[], clip: Clip): Promise<void> => {
  try {
    await page.waitForSelector(selector, { timeout: 45_000 });
    return;
  } catch (error) {
    note(`WAIT ${what}: "${selector}" did not come in 45 s: ${String(error).slice(0, 200)}`);
    await calm(page);
    await shoot(context, page, `x-nowait-${what}`, clip);
    await proof(page, `x-nowait-${what}`, errors);
    throw error;
  }
};

/** The box of the first element `selector` matches, in css px of the page. */
const boxOf = (page: Page, selector: string): Promise<Clip | null> =>
  page.evaluate((what: string) => {
    const el = document.querySelector(what);
    if (el === null) return null;
    const b = el.getBoundingClientRect();
    return { x: b.left, y: b.top, width: b.width, height: b.height };
  }, selector);

/** Scrolls the sheet's body so `selector` stands at the body's top edge (a block border), as a person scrolls to it. */
const scrollTo = async (page: Page, selector: string): Promise<void> => {
  await page.evaluate((what: string) => {
    const body = document.querySelector('[data-registry-sheet-body]');
    const el = document.querySelector(what);
    if (body === null || el === null || !(body instanceof HTMLElement)) return;
    body.scrollTop += el.getBoundingClientRect().top - body.getBoundingClientRect().top;
  }, selector);
  await page.waitForTimeout(500);
};

/** A phone picture: from the top edge of `from` down to the bottom edge of `to`, at most `max` tall (then from `max` above the end). */
const phoneClip = async (page: Page, from: string | null, to: string | null, fallbackTop: number, air = 0): Promise<Clip> => {
  const width = PH.width;
  const height = PH.height;
  const a = from === null ? null : await boxOf(page, from);
  const b = to === null ? null : await boxOf(page, to);
  const end = Math.min(height, b === null ? height : b.y + b.height + air);
  let top = a === null ? fallbackTop : Math.round(a.y);
  if (end - top > PH.max) top = Math.ceil(end - PH.max);
  if (top < 0) top = 0;
  return { x: 0, y: top, width, height: end - top };
};

/** From the top of `from` to the first of `ends` (block bottoms, longest first) that keeps the picture at most PH.max tall: whole blocks only. */
const phoneFit = async (page: Page, from: string, ends: readonly string[], air = 0): Promise<Clip> => {
  const a = await boxOf(page, from);
  for (const to of ends) {
    const b = await boxOf(page, to);
    if (a !== null && b !== null && b.y + b.height + air - a.y <= PH.max) return await phoneClip(page, from, to, 0, air);
  }
  note(`FIT none of ${ends.join(' | ')} fits ${PH.max} css px from ${from}: the last one is cut at ${PH.max}`);
  return await phoneClip(page, from, ends.at(-1) ?? null, 0, air);
};

/** The address under the QR is drawn short: a few signs and an ellipsis (the page's own text, set by the test; the link itself is untouched). */
const shortAddress = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    const label = document.querySelector('[data-download-address]')?.closest('label');
    const spans = label?.querySelectorAll(':scope > span[aria-hidden] > span');
    if (spans === undefined || spans.length < 2) return;
    (spans[0] as HTMLElement).textContent = 'https://app.example.test/get#v1;b=5Rw8…';
    (spans[1] as HTMLElement).textContent = '';
  });
  await page.waitForTimeout(200);
};
/** The sheet in its window: a laptop picture is the whole window; a phone picture starts a little above the sheet (the page behind it) and ends at the window's foot. */
const PH_SHEET_MAX = 540;
/** A phone sheet picture: from a strip of the page behind (24 px above the sheet) down to the first of `ends` (a row's foot) that keeps it at most PH_SHEET_MAX tall; no end given: the window's foot. */
const phoneSheet = async (page: Page, ends: readonly string[] = []): Promise<Clip> => {
  const info = await page.evaluate((list: readonly string[]) => {
    const panel = document.querySelector('[data-registry-sheet]')?.closest('.kt-sheet') ?? document.querySelector('[data-bottom-sheet]');
    const top = panel === null || panel === undefined ? null : Math.round(panel.getBoundingClientRect().top);
    const bottoms = list.map(one => {
      const el = document.querySelector(one);
      return el === null ? null : Math.ceil(el.getBoundingClientRect().bottom);
    });
    return { top, bottoms };
  }, ends);
  const H = PH.height;
  const from = Math.max(0, (info.top ?? H - PH_SHEET_MAX) - 24);
  let end = H;
  for (const b of info.bottoms) if (b !== null && b + 8 - from <= PH_SHEET_MAX) { end = Math.min(H, b + 8); break; }
  const y = end - from > PH_SHEET_MAX ? end - PH_SHEET_MAX : from;
  note(`PHSHEET sheet top ${info.top}, ends ${JSON.stringify(info.bottoms)}, picture from ${y} to ${end}`);
  return { x: 0, y, width: PH.width, height: end - y };
};
const WHOLE: Clip = { x: 0, y: 0, width: LAP.width, height: LAP.height };

/** A freshly opened dialog holds the keyboard focus, and Paint draws a focus ring (an indigo border) around it. The focus is let go, as the next tap does. */
const letGo = async (page: Page): Promise<void> => {
  await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
  await page.waitForTimeout(250);
};

/**
 * THE WHOLE PANEL on a laptop: the app's sheet is centred over the whole window (720 css px wide at most), so with a sheet open the list is
 * under it. The picture is then the panel itself, from the top of its title row (below the grip) to the foot of the window.
 */
interface PanelOptions {
  /** A block whose top edge the picture starts at (default: the top of the panel, its grip included). */
  readonly from?: string;
  /** A block whose bottom edge the picture ends at (default: the foot of the window). */
  readonly to?: string;
  /** Css px of the sheet's own paper kept under `to`. */
  readonly air?: number;
}
const panelClip = (page: Page, options: PanelOptions = {}): Promise<Clip> =>
  page.evaluate((o: PanelOptions) => {
    const sheet = document.querySelector('[data-registry-sheet]');
    const panel = sheet?.closest('.kt-sheet');
    if (panel === null || panel === undefined) return { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight };
    const p = panel.getBoundingClientRect();
    const top = o.from === undefined ? null : document.querySelector(o.from);
    const end = o.to === undefined ? null : document.querySelector(o.to);
    const y = Math.max(0, Math.ceil(top === null ? p.top : top.getBoundingClientRect().top));
    const bottom = Math.min(
      window.innerHeight,
      Math.round(p.bottom),
      end === null ? window.innerHeight : Math.ceil(end.getBoundingClientRect().bottom + (o.air ?? 0)),
    );
    return { x: Math.round(p.left), y, width: Math.round(p.width), height: bottom - y };
  }, options);

// ─── the four states ───────────────────────────────────────────────────────────────────────────────────────────────

/** YOU MAKE THE LINK: Sharing › My registries, the registry, an item's Share…, Send a copy, then Confirm and make link. */
const make = async (mode: Mode, device: Device): Promise<void> => {
  const { context, page, errors } = await open(mode, device);
  try {
    await settle(page, context, '[data-registries-list]', `make-${device}-${mode}`, errors, WHOLE);
    try {
      await settled(page, { within: 30_000 });
    } catch (error) {
      note(`SETTLE make ${device} ${mode}: ${String(error).slice(0, 240)}`);
      await page.waitForTimeout(1500);
    }
    await calm(page);
    const all = page.locator('.fy-drawer [data-sbar-filter="all"]');
    if (device === 'lap' && (await all.count()) > 0) {
      await all.first().dispatchEvent('click');
      await page.waitForTimeout(600);
    }
    await shoot(context, page, `x-p7e-page-${device}-${mode}`, device === 'lap' ? WHOLE : await phoneClip(page, '[data-registries-surface]', null, 0));
    await proof(page, `x-p7e-page-${device}-${mode}`, errors);
    await page.locator('[data-registry-open="Team skills"]').first().click();
    await page.waitForSelector('[data-registry-item-share="meeting-notes"]', { timeout: 30_000 });
    await calm(page);
    await shoot(context, page, `x-p7e-registry-${device}-${mode}`, device === 'lap' ? WHOLE : await phoneClip(page, '[data-registry-detail="Team skills"]', null, 0));
    await page.locator('[data-registry-item-share="meeting-notes"]').first().click();
    await page.waitForSelector('[data-share-send-copy]', { timeout: 30_000 });
    await calm(page);
    await shoot(context, page, `x-p7e-choice-${device}-${mode}`, WHOLE);
    await page.locator('[data-share-send-copy]').first().click();
    await page.waitForSelector('[data-download-make]', { timeout: 30_000 });
    await calm(page);
    await shoot(context, page, `x-p7e-before-${device}-${mode}`, device === 'lap' ? WHOLE : await phoneClip(page, '[data-registry-sheet]', null, 0));
    await proof(page, `x-p7e-before-${device}-${mode}`, errors);
    await page.locator('[data-download-make]').first().click();
    await page.waitForSelector('[data-download-qr] svg', { timeout: 30_000 });
    await calm(page);
    const file = `p7-make-${device}-${mode}`;
    await shortAddress(page);
    await shoot(context, page, file, device === 'lap' ? WHOLE : await phoneSheet(page, ['[data-download-address]']));
    await proof(page, file, errors);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

/** A TEAMMATE SEES EVERYTHING BEFORE IT INSTALLS: the review of the MCP server, from its title. */
const review = async (mode: Mode, device: Device, kind: 'mcp' | 'skill', stem: 'open' | 'files'): Promise<void> => {
  const { context, page, errors } = await open(mode, device, kind);
  try {
    await settle(page, context, '[data-registry-confirm]', `${stem}-${device}-${mode}`, errors, WHOLE);
    try {
      await settled(page, { within: 30_000 });
    } catch (error) {
      note(`SETTLE ${stem} ${device} ${mode}: ${String(error).slice(0, 240)}`);
      await page.waitForTimeout(1500);
    }
    await calm(page);
    const all = page.locator('.fy-drawer [data-sbar-filter="all"]');
    if (device === 'lap' && (await all.count()) > 0) {
      await all.first().dispatchEvent('click');
      await page.waitForTimeout(600);
    }
    const file = `p7-${stem}-${device}-${mode}`;
    if (stem === 'files') await scrollTo(page, '[data-review-body]');
    await letGo(page);
    await shoot(context, page, file, device === 'lap' ? WHOLE : await phoneSheet(page, stem === 'open' ? ['[data-review-line="Digest"]', '[data-review-line="Version"]', '[data-review-line="Into"]', '[data-registry-confirm] > div > div:nth-child(5)', '[data-registry-confirm] > div > div:nth-child(4)'] : ['[data-review-file]:last-of-type'])); 
    await proof(page, file, errors);
    if (kind === 'mcp' && stem === 'open' && device === 'ph') {
      await scrollTo(page, '[data-review-body]');
      await shoot(context, page, `x-p7e-runs-ph-${mode}`, await phoneClip(page, '[data-review-body]', null, PH.height - PH.max));
    }
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

/** ITS SECRETS ARE YOURS: the review's "Secrets it asks for", the picker opened on the person's own secrets (names only). */
const keys = async (mode: Mode, device: Device): Promise<void> => {
  const { context, page, errors } = await open(mode, device, 'mcp');
  try {
    await settle(page, context, '[data-registry-secret-picker]', `keys-${device}-${mode}`, errors, WHOLE);
    try {
      await settled(page, { within: 30_000 });
    } catch (error) {
      note(`SETTLE keys ${device} ${mode}: ${String(error).slice(0, 240)}`);
      await page.waitForTimeout(1500);
    }
    await calm(page);
    const all = page.locator('.fy-drawer [data-sbar-filter="all"]');
    if (device === 'lap' && (await all.count()) > 0) {
      await all.first().dispatchEvent('click');
      await page.waitForTimeout(600);
    }
    await scrollTo(page, '[data-registry-secrets]');
    const from = '[data-registry-secrets]';
    const secretClip = async (): Promise<Clip> =>
      device === 'lap'
        ? await panelClip(page, { from: '[data-review-body]', to: '[data-registry-install]', air: 10 })
        : await phoneClip(page, from, '[data-registry-install]', 0, 10);
    await shoot(context, page, `x-p7e-keys-closed-${device}-${mode}`, await secretClip());
    await proof(page, `x-p7e-keys-closed-${device}-${mode}`, errors);
    // The choice itself, as a person makes it: NOTES_TOKEN (the name is the person's own; no value is ever in the page).
    await page.locator('[data-registry-secret-picker] [data-select-box]').first().click();
    await page.waitForSelector('[role="option"]', { timeout: 15_000 });
    await calm(page);
    await shoot(context, page, `x-p7e-keys-open-${device}-${mode}`, device === 'lap' ? WHOLE : await secretClip());
    const option = page.locator('[role="option"]').filter({ hasText: 'NOTES_TOKEN' }).first();
    await option.click();
    await page.waitForTimeout(900);
    await letGo(page);
    await shoot(context, page, `p7-keys-${device}-${mode}`, device === 'lap' ? WHOLE : await phoneSheet(page));
    await proof(page, `p7-keys-${device}-${mode}`, errors);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

/** DIAGNOSTIC (FY_SITE_ONLY=diag): the page and the review on both devices, in light, shot and described whatever they show. Never throws. */
const diag = async (): Promise<void> => {
  for (const device of ['lap', 'ph'] as const)
    for (const review of ['', 'mcp', 'skill']) {
      const what = `diag-${device}-${review === '' ? 'page' : review}`;
      const { context, page, errors } = await open('light', device, review);
      try {
        await page.waitForSelector('[data-registries-surface], [data-registry-sheet]', { timeout: 40_000 }).catch(error => note(`WAIT ${what}: ${String(error).slice(0, 160)}`));
        await calm(page);
        await page.waitForTimeout(2500);
        await shoot(context, page, `x-${what}`, device === 'lap' ? WHOLE : { x: 0, y: 0, width: PH.width, height: PH.height });
        await proof(page, `x-${what}`, errors);
      } catch (error) {
        note(`DIAG ${what}: ${String(error).slice(0, 400)}`);
      } finally {
        await context.close();
      }
    }
};

/** One JPEG with every shot of one device and mode side by side, to look at them with one pull. */
const contact = async (device: Device, mode: Mode): Promise<void> => {
  const names = (await readFile(join(OUT, 'measure.txt'), 'utf8'))
    .split('\n')
    .filter(line => line.startsWith(`SIZE `) && line.includes(`-${device}-${mode} css`))
    .map(line => line.slice(5).split(' css')[0] ?? '')
    .filter(name => name !== '');
  if (names.length === 0) return;
  const context = await browser.newContext({ viewport: { width: 1800, height: 2800 } });
  try {
    const page = await context.newPage();
    const pictures = await Promise.all(
      names.map(async name => ({ name, data: (await readFile(join(OUT, `${name}.png`))).toString('base64') })),
    );
    const url = await page.evaluate(
      async (input: { pictures: { name: string; data: string }[]; device: string; ground: string }) => {
        const scale = input.device === 'lap' ? 0.5 : 1;
        const columns = input.device === 'lap' ? 2 : 4;
        const pad = 8;
        const label = 22;
        const loaded: { img: HTMLImageElement; name: string }[] = [];
        for (const one of input.pictures) {
          const img = new Image();
          img.src = `data:image/png;base64,${one.data}`;
          await img.decode();
          loaded.push({ img, name: one.name });
        }
        const cellW = Math.max(...loaded.map(one => one.img.naturalWidth * scale));
        const cellH = Math.max(...loaded.map(one => one.img.naturalHeight * scale));
        const rows = Math.ceil(loaded.length / columns);
        const c = document.createElement('canvas');
        c.width = columns * (cellW + pad) + pad;
        c.height = rows * (cellH + label + pad) + pad;
        const x = c.getContext('2d');
        if (x === null) throw new Error('no canvas');
        // The page's own ground for this mode, so one picture shows how each shot sits on the page.
        x.fillStyle = input.ground;
        x.fillRect(0, 0, c.width, c.height);
        x.font = '16px sans-serif';
        loaded.forEach((one, index) => {
          const left = pad + (index % columns) * (cellW + pad);
          const top = pad + Math.floor(index / columns) * (cellH + label + pad);
          x.fillStyle = '#000';
          x.fillRect(left, top, cellW, label);
          x.fillStyle = '#fff';
          x.fillText(one.name, left + 4, top + 16);
          x.drawImage(one.img, left, top + label, one.img.naturalWidth * scale, one.img.naturalHeight * scale);
        });
        return { url: c.toDataURL('image/jpeg', 0.78).split(',')[1] as string, w: c.width, h: c.height, n: loaded.length };
      },
      { pictures, device, ground: GROUND[mode] },
    );
    await writeFile(join(OUT, `x-sheet-${device}-${mode}.jpg`), Buffer.from(url.url, 'base64'));
    note(`SHEET x-sheet-${device}-${mode}.jpg ${url.w}x${url.h} with ${url.n} pictures: ${names.join(', ')}`);
  } finally {
    await context.close();
  }
};

describe('round 9: part 7 in the big window, in Paint', () => {
  it('diag', async () => {
    if (!want('diag')) return;
    if (failure !== '') throw new Error(failure);
    await diag();
  }, 400_000);
  for (const mode of ['light', 'dark'] as const)
    for (const device of ['lap', 'ph'] as const) {
      it(`${device} ${mode}`, async () => {
        if (!want(device)) return;
        if (failure !== '') throw new Error(failure);
        await make(mode, device);
        await review(mode, device, 'mcp', 'open');
        await review(mode, device, 'skill', 'files');
        await keys(mode, device);
        await contact(device, mode);
      }, 560_000);
    }
});
