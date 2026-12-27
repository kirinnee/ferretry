/**
 * THROWAWAY (never merged): ROUND 9, PART 3 ("See what your agent sees. Take over when it needs you."), IN PAINT, IN THE WINDOW.
 *
 * THE REAL APP over the story's fake machine (`packages/app/tests/integration/fixtures/zz-p3-scene.tsx`). No kit guard and no kit
 * paper: the app wears Paint by itself from `?style=paint&palette=watercolour&mode=…`.
 *
 *   p3-terminal-lap-<mode>      the window (860 x 620) with Kai's CONSOLE tab open: the agent's own pane, live, and its key field
 *   p3-browser-lap-<mode>       the window with Kai's BROWSER page tab open, its chip's detail open: the ask and the Take over button
 *   p3-connection-lap-<mode>    the window on the machine's Settings › Connection page, its details open
 *   p3-network-lap-<mode>       the window on Kai's chat while this device's link is slow: the snail and its open notice
 *   p3-<site>-ph-<mode>         the same state on the phone (340 wide, at most 420 tall), whole rows
 *   prev-light-… / prev-dark-…  the same picture flattened over the page's light / dark colour, only to LOOK at
 *   x-p3-browser-typing-…       a SPARE: the same page while Kai is typing in it (chip "Ferret")
 *
 * WHAT THE TEST DOES BY HAND (said in FINAL.md): (1) the list is put on "All" by a click, as a person taps it; (2) on a laptop the
 * Stop button beside "Your turn" is made INVISIBLE by ONE CSS line (as round 8 did): today's app draws it beside a finished turn;
 * (3) tabs, the chip, the notice and "Details" are opened by clicks, as a person does; (4) the slow link is the BROWSER'S OWN word:
 * an init script gives `navigator.connection.saveData = true` before the page loads (the app's own test does the same), and the
 * app's detector turns the mode on by itself; (5) the browser page's PICTURE is made by the test: a made-up sign-in page is
 * rendered by Chrome and its JPEG is handed to the fake machine's recorded stream in the daemon's own byte format (FYBC chunks of
 * an FYBF envelope), at the size the app itself asked for. Nothing of the app is changed.
 *
 * Proof lines go to `<FY_TRIAL_DIR>/measure.txt`. `FY_SITE_ONLY=terminal,browser,connection,network,typing` narrows a run.
 */
import { afterAll, beforeAll, describe, it } from 'bun:test';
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
import { encodeFrameEnvelope } from '../../../../browsers/daemon/stream/envelope.ts';
import { encodeBrowserStreamChunks } from '../../../../browsers/contract/wire/stream.ts';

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
/** `FY_SITE_ONLY` may name sites (terminal, browser, connection, network, typing, card) and sizes (lap, ph); a kind it does not name is wanted. */
const SIZES = ['lap', 'ph'] as const;
const onlySites = ONLY.filter(name => !(SIZES as readonly string[]).includes(name));
const onlySizes = ONLY.filter(name => (SIZES as readonly string[]).includes(name));
const wantSite = (site: string): boolean => onlySites.length === 0 || onlySites.includes(site);
const wantSize = (kind: string): boolean => onlySizes.length === 0 || onlySizes.includes(kind);

const SCENE = resolve(packageRoot, '../../../../../app/tests/integration/fixtures/zz-p3-scene.tsx');
/** The SPARE: the real Connection card with a made-up measured choice. */
const CARD = resolve(packageRoot, '../../../../../app/tests/integration/fixtures/zz-p3-card-scene.tsx');
const PACK = resolve(packageRoot, '../../../../../app/src/theme/packs/style/paint');
const CSS = 'html,body{margin:0}body{padding:0}';

/** The landing page rounds a window picture at 14 css px and adds the shadow itself. */
const RADIUS = 14;
const LAP_W = 860;
const LAP_H = 620;
const PH_W = 340;
const PH_H = 740;
const PH_MAX = 420;
/** The owner's word for the head of the chat: "Your turn" only. TODAY'S APP DRAWS STOP beside it on a laptop (round 8). */
const NO_STOP = '[data-ferret-stop]{visibility:hidden !important}';
const SITES = ['terminal', 'browser', 'connection', 'network'] as const;
type Site = (typeof SITES)[number];
const GROUND: Readonly<Record<Mode, string>> = { light: '#faf5ec', dark: '#14152c' };
/** A browser that says saving data is on, so the slow-link mode turns on by itself (the app's own test uses this line). */
const SAVING_DATA = `Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true, effectiveType: '4g', rtt: 50, addEventListener() {}, removeEventListener() {} } });`;
const PAGE_ID = 'hb-7f3a';
const CHAT = '/d/ws/ferrets/kai/chat';
const CONNECTION = '/d/ws/settings/connections/connection';

let browser: Browser;
let directory = '';
let server: PaintServer | undefined;
let built: Built | undefined;
let builtCard: Built | undefined;
let failure = '';

beforeAll(async () => {
  browser = await sharedChromium();
  await mkdir(OUT, { recursive: true });
  directory = await mkdtemp(join(tmpdir(), 'ferretry-site-p3-'));
  try {
    built = await buildScene(packageRoot, join(directory, 'p3'), SCENE);
    note(`BUILT p3: ${SCENE}`);
  } catch (error) {
    failure = String(error);
    note(`BUILD FAILED p3: ${String(error).slice(0, 2400)}`);
  }
  try {
    builtCard = await buildScene(packageRoot, join(directory, 'p3card'), CARD);
    note(`BUILT card: ${CARD}`);
  } catch (error) {
    note(`BUILD FAILED card (the spare only): ${String(error).slice(0, 2400)}`);
  }
  if (built !== undefined)
    server = startPaintServer({
      built: [built, ...(builtCard === undefined ? [] : [builtCard])],
      pages: { [SCENE]: { css: CSS }, ...(builtCard === undefined ? {} : { [CARD]: { css: CSS } }) },
      packFolder: PACK,
      note,
    });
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

/** Opens one of the story's pages wearing Paint and waits until it is still. */
const openApp = async (
  context: BrowserContext,
  origin: string,
  mode: Mode,
  path: string,
  ready: string,
  more: Readonly<Record<string, string>> = {},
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
    ...more,
  });
  await page.goto(`${origin}${path}?${query}`);
  await page.waitForSelector(ready, { timeout: 150_000 });
  try {
    await settled(page, { within: 30_000 });
  } catch (error) {
    note(`SETTLE ${path} ${mode}: ${String(error).slice(0, 240)}`);
    await page.waitForTimeout(1500);
  }
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(900);
  return { page, errors };
};

/** Writes the PNG, then its WebP twin with ALPHA outside a rounded window, and two flattened previews to look at. */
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
      `SIZE ${file} css ${out.w / 2}x${out.h / 2} png ${out.w}x${out.h} webp ${out.webp.length} B; ALPHA (0 to 255) corner ${out.corner}, corner far ${out.corner2}, left edge mid ${out.edge}, middle ${out.middle}; radius ${RADIUS} css px`,
    );
  } finally {
    await conv.close();
  }
};

/** The list, the head and the badge: what the drawer draws (the facts of round 8). */
const noteList = async (page: Page, file: string): Promise<void> => {
  const g = await page.evaluate(() => {
    const flat = (words: string): string => words.replace(/\s+/gu, ' ').trim();
    const listBox = document.querySelector('.fy-sbar__list');
    const lb = listBox?.getBoundingClientRect() ?? null;
    const rows =
      listBox === null
        ? []
        : ([...listBox.querySelectorAll('[data-sbar-row]')] as HTMLElement[]).map(li => {
            const b = li.getBoundingClientRect();
            return {
              text: flat(li.querySelector('.fy-sbar__name')?.textContent ?? '').slice(0, 50),
              y: b.top,
              bottom: b.bottom,
              mark: li.querySelector('[role="img"]')?.getAttribute('title') ?? '',
              active: li.querySelector('.fy-sbar__session')?.getAttribute('aria-current') === 'page',
            };
          });
    const heads =
      listBox === null
        ? []
        : ([...listBox.querySelectorAll('.fy-sbar__project')] as HTMLElement[]).map(h => flat(h.textContent ?? ''));
    const lastUnder = rows.reduce((lowest, one) => Math.max(lowest, one.bottom), 0);
    const stops = [...document.querySelectorAll('[data-ferret-stop]')] as HTMLElement[];
    // Every small number drawn in the drawer's icon bar (the inbox badge among them).
    const badges = [...document.querySelectorAll('.fy-drawer *')]
      .filter(el => el.children.length === 0 && /^\d{1,3}$/u.test((el.textContent ?? '').trim()))
      .map(el => `${(el.textContent ?? '').trim()}${el.getBoundingClientRect().width > 0 ? '' : ' (hidden)'}`)
      .filter(one => !one.includes('hidden'));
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
    return {
      axes: `${document.documentElement.dataset.style ?? '-'}/${document.documentElement.dataset.palette ?? '-'}/${document.documentElement.dataset.mode ?? '-'}`,
      segments: [...document.querySelectorAll('.fy-sbar__seg')]
        .map(b => `${flat(b.textContent ?? '')}${b.getAttribute('aria-pressed') === 'true' ? '*' : ''}`)
        .join(' | '),
      heads,
      rows,
      listBox: lb === null ? null : `${lb.width.toFixed(1)}x${lb.height.toFixed(1)} at ${lb.left.toFixed(1)},${lb.top.toFixed(1)} (bottom ${lb.bottom.toFixed(1)})`,
      blankUnder: lb === null ? -1 : lb.bottom - lastUnder,
      statusLine: flat(document.querySelector('.fy-ferret-statusline')?.textContent ?? '').slice(0, 120),
      stopsDrawn: stops.filter(b => b.getBoundingClientRect().width > 0 && getComputedStyle(b).visibility !== 'hidden').length,
      badges,
      fonts: [...bySize].sort((a, b) => a[0] - b[0]).map(([size, count]) => `${size} x${count}`).join(', '),
      smallest: texts.sort((a, b) => a.size - b[0]).slice(0, 14).map(one => `${one.size} "${one.words}"`).join(' | '),
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  note(`LIST ${file}: axes ${g.axes}; segments "${g.segments}"; list box ${g.listBox}; blank under the last row ${g.blankUnder.toFixed(1)}; heads ${g.heads.join(' / ')}`);
  note(`ROWS ${file}: ${g.rows.map(row => `"${row.text}"${row.active ? ' [selected]' : ''} ${row.mark} y${row.y.toFixed(1)}-${row.bottom.toFixed(1)}`).join(' | ')}`);
  note(`HEAD ${file}: status line "${g.statusLine}"; Stop drawn ${g.stopsDrawn}; numbers in the drawer [${g.badges.join(', ')}]; overflow-x ${g.overflowX}`);
  note(`FONTS ${file}: ${g.fonts}`);
  note(`SMALLEST ${file}: ${g.smallest}`);
};

const listAll = async (page: Page): Promise<void> => {
  const all = page.locator('.fy-drawer [data-sbar-filter="all"]');
  if ((await all.count()) > 0) {
    await all.first().click();
    await page.waitForTimeout(800);
  }
};

const noteLook = async (page: Page, file: string, errors: readonly string[]): Promise<void> => {
  note(`LOOK ${file}\n  ${await lookReport(page)}`);
  note(
    `PAGE ${file} window ${await page.evaluate(() => `${window.innerWidth}x${window.innerHeight}`)} errors ${errors.length}${errors.length > 0 ? ` :: ${errors.slice(0, 4).join(' | ').slice(0, 700)}` : ''}`,
  );
};

/** The facts of one site: what the real screen says, in its own words. */
const noteSite = async (page: Page, site: Site, file: string): Promise<void> => {
  const g = await page.evaluate(
    (which: string) => {
      const flat = (words: string | null | undefined): string => (words ?? '').replace(/\s+/gu, ' ').trim();
      const box = (el: Element | null): string => {
        if (el === null) return '-';
        const b = el.getBoundingClientRect();
        return `${b.width.toFixed(1)}x${b.height.toFixed(1)} at ${b.left.toFixed(1)},${b.top.toFixed(1)} (bottom ${b.bottom.toFixed(1)})`;
      };
      const inkOf = (el: Element | null): string => {
        if (el === null) return '-';
        const cs = getComputedStyle(el);
        return `colour ${cs.color} on ${cs.backgroundColor} (font ${cs.fontSize})`;
      };
      const tabs = [...document.querySelectorAll('[data-side-tab-row] [role="tab"], [data-phone-tab-row] [role="tab"]')].map(tab => ({
        label: flat(tab.getAttribute('data-tab-title') ?? tab.textContent).slice(0, 40),
        selected: tab.getAttribute('aria-selected') === 'true',
        status: tab.querySelector('[data-tab-status]')?.getAttribute('data-tab-status') ?? '',
      }));
      const out: Record<string, string> = { tabs: JSON.stringify(tabs) };
      if (which === 'terminal') {
        const console_ = document.querySelector('[data-workspace-console]');
        const pre = console_?.querySelector('pre') ?? null;
        out.console = box(console_);
        out.hint = flat(console_?.querySelector('[data-console-hint] summary')?.textContent).slice(0, 120);
        out.paneHead = flat(console_?.querySelector('[role="status"]')?.parentElement?.textContent).slice(0, 160);
        out.pre = `${box(pre)}; font ${pre === null ? '-' : getComputedStyle(pre).fontFamily.slice(0, 40)} ${pre === null ? '-' : getComputedStyle(pre).fontSize}; lines ${pre === null ? 0 : (pre.textContent ?? '').split('\n').length}; dim runs ${console_?.querySelectorAll('[data-terminal-dim]').length ?? 0}; mode button "${flat(console_?.querySelector('[data-terminal-fit]')?.textContent)}"`;
        out.preText = flat(pre?.textContent).slice(0, 420);
        out.input = `"${flat(console_?.querySelector('[data-console-input]')?.getAttribute('placeholder'))}" ${box(console_?.querySelector('[data-console-input]')?.closest('label') ?? null)}`;
        out.scroll = pre === null ? '-' : `scrollH ${pre.parentElement?.parentElement?.scrollHeight} clientH ${pre.parentElement?.parentElement?.clientHeight}`;
      } else if (which === 'browser' || which === 'typing') {
        const chip = document.querySelector('[data-browser-chip]');
        const detail = document.querySelector('[data-browser-chip-detail]');
        const take = [...(detail?.querySelectorAll('button') ?? [])].find(b => /take over/iu.test(b.textContent ?? ''));
        const frame = document.querySelector('img[alt="Live remote browser frame"]');
        out.bar = box(document.querySelector('[data-browser-bar]'));
        out.name = flat(document.querySelector('[data-browser-bar-part="page"]')?.textContent).slice(0, 60);
        out.address = document.querySelector('[data-browser-bar-part="address"] input')?.value ?? '-';
        out.chip = `"${flat(chip?.textContent)}" kind ${chip?.getAttribute('data-browser-chip')} tone ${chip?.getAttribute('data-tone')} attention ${chip?.getAttribute('data-attention') !== null} ${box(chip)}`;
        out.detail = `${box(detail)} :: ${flat(detail?.textContent).slice(0, 420)}`;
        out.take = take === undefined ? 'NO TAKE OVER BUTTON IN THE DETAIL' : `"${flat(take.textContent)}" ${box(take)}; ${inkOf(take)}`;
        out.frame = frame === null ? 'NO FRAME' : `${box(frame)}; natural ${frame.naturalWidth}x${frame.naturalHeight}; srcset "${frame.srcset}"`;
        out.cover = document.querySelector('[data-browser-unavailable]')?.getAttribute('data-browser-unavailable') ?? 'none';
        out.progress = flat(document.querySelector('[data-browser-progress]')?.textContent);
      } else if (which === 'connection') {
        const card = document.querySelector('[data-active-carrier]');
        out.card = box(card);
        out.carrier = card?.getAttribute('data-carrier-kind') ?? '-';
        out.status = flat(card?.querySelector('[data-connection-status]')?.textContent).slice(0, 200);
        out.statusKind = card?.querySelector('[data-connection-status]')?.getAttribute('data-connection-status') ?? '-';
        out.detailsOpen = card?.querySelector('[data-connection-details-toggle]')?.getAttribute('aria-expanded') ?? '-';
        out.cardText = flat(card?.textContent).slice(0, 900);
        out.page = flat(document.querySelector('.fy-main')?.textContent).slice(0, 1400);
      } else if (which === 'network') {
        const button = document.querySelector('[data-link-indicator-button]');
        const panel = document.querySelector('[data-link-indicator-panel]');
        out.button = `${box(button)}; ${inkOf(button)}; in drawer ${button?.closest('[data-slot="drawer"]') !== null && button?.closest('[data-slot="drawer"]') !== undefined}`;
        out.panel = `${box(panel)}; position ${panel === null ? '-' : getComputedStyle(panel).position}; in drawer ${panel?.closest('[data-slot="drawer"]') !== null && panel?.closest('[data-slot="drawer"]') !== undefined} :: ${flat(panel?.textContent).slice(0, 520)}`;
        out.why = flat(panel?.querySelector('[data-link-indicator-why]')?.textContent);
      }
      return out;
    },
    site,
  );
  for (const [key, value] of Object.entries(g)) note(`${site.toUpperCase()} ${file} ${key}: ${value}`);
};

/** THE MADE-UP PAGE the agent is on: a sign-in page with a human check. Rendered by Chrome at the size the app asked for. */
const PAGE_HTML = (): string => `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;min-height:100%;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;background:#eef1f6;color:#1c2333}
.bar{height:44px;background:#fff;border-bottom:1px solid #e3e7ee;display:flex;align-items:center;padding:0 20px;font-weight:700;font-size:16px;color:#2447a9}
.card{width:300px;max-width:calc(100% - 32px);margin:12px 12px 12px 20px;background:#fff;border:1px solid #e3e7ee;border-radius:12px;padding:16px 18px;box-sizing:border-box;box-shadow:0 8px 24px rgba(20,30,60,.06)}
h1{font-size:20px;margin:0 0 12px}
.check{border:1px solid #cfd6e2;border-radius:8px;padding:12px;display:flex;gap:12px;align-items:center;background:#fafbfc}
.box{width:24px;height:24px;border:2px solid #2447a9;border-radius:4px;background:#fff;flex:none}
.check b{font-size:14px;display:block}
.check span{font-size:12px;color:#5b6478}
label{display:block;font-size:13px;font-weight:600;margin:12px 0 5px}
input{width:100%;box-sizing:border-box;height:38px;border:1px solid #cfd6e2;border-radius:8px;padding:0 12px;font-size:15px}
button{margin-top:16px;width:100%;height:42px;border:0;border-radius:8px;background:#a9b6e0;color:#fff;font-size:15px;font-weight:600}
</style></head><body>
<div class="bar">Harbor Books</div>
<div class="card">
<h1>Sign in</h1>
<div class="check"><span class="box"></span><div><b>Verify you are a person</b><span>Tick the box to continue.</span></div></div>
<label for="e">Email</label><input id="e" value="kai@harborbooks.example">
<label for="p">Password</label><input id="p" type="password" value="............">
<button>Sign in</button>
</div></body></html>`;

/** Hands the browser tab its picture: a JPEG of the made-up page, in the daemon's own stream bytes, at the size the app asked for. */
const feedFrame = async (page: Page, file: string): Promise<void> => {
  await page.waitForFunction(() => ((window as unknown as { __p3?: { streams: unknown[] } }).__p3?.streams.length ?? 0) > 0, null, {
    timeout: 90_000,
  });
  let asked = false;
  try {
    await page.waitForFunction(() => (window as unknown as { __p3?: { resize: unknown } }).__p3?.resize !== null, null, {
      timeout: 14_000,
    });
    asked = true;
  } catch {
    // the app did not ask: the display's own box is used
  }
  const facts = await page.evaluate(() => {
    const p3 = (window as unknown as { __p3: { resize: { width: number; height: number; scale?: number } | null; actions: string[] } }).__p3;
    const b = document.querySelector('.fy-remote-browser-canvas')?.getBoundingClientRect();
    return { resize: p3.resize, actions: p3.actions.join(','), box: b === undefined ? null : { width: b.width, height: b.height } };
  });
  const width = Math.round(facts.resize?.width ?? facts.box?.width ?? 600);
  const height = Math.round(facts.resize?.height ?? facts.box?.height ?? 480);
  const scale = facts.resize?.scale ?? 1;
  note(
    `FRAME ${file}: the app asked ${asked ? 'a layout' : 'NO layout'} ${JSON.stringify(facts.resize)}; display box ${JSON.stringify(facts.box)}; actions so far [${facts.actions}]; picture ${width}x${height} css at scale ${scale}`,
  );
  const render = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: scale,
    colorScheme: 'light',
  });
  let jpeg: Buffer;
  try {
    const shot = await render.newPage();
    await shot.setContent(PAGE_HTML(), { waitUntil: 'load' });
    await shot.evaluate(() => document.fonts.ready);
    jpeg = (await shot.screenshot({ type: 'jpeg', quality: 90 })) as Buffer;
    await shot.close();
  } finally {
    await render.close();
  }
  const envelope = encodeFrameEnvelope(PAGE_ID, new Uint8Array(jpeg), scale, { width, height });
  if (!envelope.ok) throw new Error(`the frame envelope was refused: ${envelope.message}`);
  const chunks = encodeBrowserStreamChunks(1, envelope.value, 48 * 1024).map(chunk =>
    Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).toString('base64'),
  );
  note(`FRAME ${file}: jpeg ${jpeg.length} B; envelope ${envelope.value.byteLength} B; ${chunks.length} chunk(s)`);
  const pushed = await page.evaluate(
    (list: string[]) => (window as unknown as { __p3: { push: (chunks: string[]) => number } }).__p3.push(list),
    chunks,
  );
  await page.waitForSelector('img[alt="Live remote browser frame"]', { timeout: 30_000 });
  note(`FRAME ${file}: ${pushed} chunk(s) pushed; the viewer paints a frame`);
  await page.waitForTimeout(700);
};

const openTab = async (page: Page, label: string, phone: boolean): Promise<void> => {
  if (phone) {
    const chips = await page.evaluate(() =>
      [...document.querySelectorAll('[data-phone-chip]')].map(chip => chip.getAttribute('title') ?? chip.textContent ?? '').slice(0, 20),
    );
    note(`PHONE tabs: ${JSON.stringify(chips)}`);
    const chip = page.locator('[data-phone-chip]').filter({ hasText: new RegExp(label, 'u') });
    const n = await chip.count();
    if (n === 0) throw new Error(`no phone tab named ${label}: ${JSON.stringify(chips)}`);
    try {
      await chip.first().click({ timeout: 8000 });
    } catch {
      // a tab chip that cannot be pressed in place: the same act through the tab grid (a card per tab), or the press itself
      note(`PHONE tab chip ${label}: not pressable in place; pressed by the page's own click`);
      await chip.first().evaluate(el => (el as HTMLElement).click());
    }
  } else {
    // On a laptop the tabs live in the ferret's SIDE COLUMN, closed until a person opens it (the toggle beside the title).
    const sideOpen = await page.evaluate(() => {
      const side = document.querySelector('[data-ferret-side]');
      return side !== null && getComputedStyle(side).display !== 'none';
    });
    if (!sideOpen) {
      await page.locator('[data-side-toggle]').first().click();
      await page.waitForTimeout(1800);
    }
    const tab = page.locator('[data-side-tab-row] [role="tab"]').filter({ hasText: new RegExp(label, 'u') });
    const n = await tab.count();
    if (n === 0) throw new Error(`no tab named ${label}`);
    await tab.first().click();
  }
  await page.waitForTimeout(1200);
};

/**
 * WHERE A PHONE PICTURE IS CUT: in a GAP between rows, never through one. What a cut must not go through: every visible line of text,
 * and every small drawn thing (a button, a field, an icon, a chip, a pill, a row with its own fill or line; at most 90 css px tall).
 * Big containers (a panel, the page picture, the window) are not rows: a cut may pass through their inside.
 * `top`: the picture runs from the window's top down to a cut at most `max` down (the limit itself when it lies in a gap).
 * `bottom`: the picture runs from a cut down to the window's foot, at most `max` tall (the first gap at or below the limit).
 */
const phoneCut = (
  page: Page,
  anchor: 'top' | 'bottom',
  max: number,
): Promise<{ readonly top: number; readonly bottom: number; readonly why: string }> =>
  page.evaluate(
    ({ anchorOf, limitOf }: { anchorOf: 'top' | 'bottom'; limitOf: number }) => {
      const H = window.innerHeight;
      interface R {
        readonly top: number;
        readonly bottom: number;
      }
      const alpha = (colour: string): number => {
        const match = /rgba?\(([^)]+)\)/u.exec(colour);
        if (match === null) return colour === 'transparent' ? 0 : 1;
        const parts = (match[1] ?? '').split(/[ ,/]+/u).filter(part => part !== '');
        return parts.length >= 4 ? Number.parseFloat(parts[3] ?? '1') : 1;
      };
      const obstacles: R[] = [];
      for (const el of document.body.querySelectorAll('*')) {
        const cs = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') continue;
        if (r.width < 0.5 || r.height < 0.5 || r.height > 90 || r.bottom <= 0 || r.top >= H) continue;
        const name = el.tagName.toLowerCase();
        const drawn =
          ['button', 'input', 'textarea', 'select', 'svg', 'img', 'canvas'].includes(name) ||
          el.getAttribute('role') === 'img' ||
          alpha(cs.backgroundColor) > 0.01 ||
          (Number.parseFloat(cs.borderTopWidth) > 0 && alpha(cs.borderTopColor) > 0.01) ||
          (Number.parseFloat(cs.borderBottomWidth) > 0 && alpha(cs.borderBottomColor) > 0.01);
        if (drawn) obstacles.push({ top: r.top, bottom: r.bottom });
      }
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        if ((node.textContent ?? '').trim() === '') continue;
        const parent = node.parentElement;
        if (parent !== null) {
          const cs = getComputedStyle(parent);
          if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') continue;
        }
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const rect of range.getClientRects())
          if (rect.height > 0.5 && rect.width > 0.5 && rect.bottom > 0 && rect.top < H)
            obstacles.push({ top: rect.top, bottom: rect.bottom });
      }
      const clean = (y: number): boolean => !obstacles.some(one => one.top < y - 0.5 && one.bottom > y + 0.5);
      if (anchorOf === 'top') {
        let cut = limitOf;
        let why = `top anchor: the limit ${limitOf} lies in a gap`;
        if (!clean(limitOf)) {
          let y = limitOf;
          while (y > 0 && !clean(y)) y -= 0.5;
          let a = y;
          while (a - 0.5 > 0 && clean(a - 0.5)) a -= 0.5;
          cut = a + Math.min(10, y - a);
          why = `top anchor: the limit ${limitOf} cuts a row; moved up to the gap [${a}, ${y}], cut at ${cut}`;
        }
        // A group header (`.fy-sbar__project`) with none of its rows under the cut is a dangling label: cut above it instead.
        for (const head of document.querySelectorAll('.fy-sbar__project')) {
          const r = head.getBoundingClientRect();
          if (r.height > 0 && r.bottom <= cut + 1 && r.bottom > cut - 44) {
            let yy = r.top - 1;
            while (yy > 0 && !clean(yy)) yy -= 0.5;
            cut = yy;
            why += `; a group header ended right above the cut, so it is cut above the header at ${yy}`;
            break;
          }
        }
        return { top: 0, bottom: cut, why };
      }
      const limit = H - limitOf;
      let y = limit;
      while (y < H && !clean(y)) y += 0.5;
      let b = y;
      while (b + 0.5 < H && clean(b + 0.5)) b += 0.5;
      const cut = b - Math.min(10, b - y);
      return {
        top: cut,
        bottom: H,
        why: `bottom anchor: the limit ${limit} cuts a row: moved down to the gap [${y}, ${b}], cut at ${cut} (${obstacles.length} obstacles)`,
      };
    },
    { anchorOf: anchor, limitOf: max },
  );

/** THE SPARE: the real Connection card on a bare page, with its details open (what the panel says once a way is connected). */
const shootCard = async (mode: Mode): Promise<void> => {
  if (builtCard === undefined) {
    note(`CARD not built: skipped`);
    return;
  }
  const origin = server?.origin ?? '';
  const file = `x-p3-connection-relay-lap-${mode}`;
  const context = await paintContext(browser, { mode, width: LAP_W, height: 900, touch: false });
  try {
    await block(context, origin);
    const query = new URLSearchParams({ e: CARD, theme: `watercolour-${mode}`, way: 'relay' });
    const { page, errors } = await openApp(context, origin, mode, '/', '[data-connection-preference] [data-active-carrier]', Object.fromEntries(query));
    await page.locator('[data-connection-details-toggle]').first().click();
    await page.waitForTimeout(800);
    const box = await page.evaluate(() => {
      const b = (document.querySelector('[data-connection-preference]') as HTMLElement).getBoundingClientRect();
      return { x: b.left, y: b.top, width: b.width, height: b.height };
    });
    note(`CARD ${file}: axes ${await page.evaluate(() => '' + document.documentElement.dataset.style + '/' + document.documentElement.dataset.palette + '/' + document.documentElement.dataset.mode)}; block ${JSON.stringify(box)}`);
    await noteSite(page, 'connection', file);
    await shootWindow(context, page, file, { x: 0, y: 0, width: LAP_W, height: Math.ceil(box.y + box.height + 24) });
    await noteLook(page, file, errors);
    note(`SHOT ${file} done`);
  } finally {
    await context.close();
  }
};

const readyOf = (site: Site): string => (site === 'connection' ? '[data-active-carrier]' : '[data-composer-send]');
const pathOf = (site: Site): string => (site === 'connection' ? CONNECTION : CHAT);

/** The side column's own "Expand": it takes the whole row beside the list (a laptop; below 720 there is no button). */
const expandSide = async (page: Page): Promise<void> => {
  const button = page.locator('button[data-side-expand="off"]');
  if ((await button.count()) === 0) {
    note('EXPAND: no Expand button on this screen');
    return;
  }
  await button.first().click();
  await page.waitForTimeout(1400);
  note('EXPAND: the side column expanded');
};

/** The variants of a screen: the stems that the page picks up are `p3-<site>`; the spares are `x-…`. */
type Variant = Site | 'netdetail' | 'terminalwide' | 'browserwide';
const baseOf = (variant: Variant): Site =>
  variant === 'netdetail' ? 'network' : variant === 'terminalwide' ? 'terminal' : variant === 'browserwide' ? 'browser' : variant;
const stemOf = (variant: Variant): string =>
  variant === 'netdetail'
    ? 'x-p3-network-detail'
    : variant === 'terminalwide'
      ? 'x-p3-terminal-wide'
      : variant === 'browserwide'
        ? 'x-p3-browser-wide'
        : `p3-${variant}`;
/** A SPARE window wider than the 860 frame: the side column then sits beside the chat and its Expand takes the whole row. */
const WIDE_W = 1000;

/** The chat above the side column is scrolled to its foot and its first row can be cut through ("Kai" half drawn): move it up by a few px. */
const tidyChat = async (page: Page): Promise<void> => {
  const moved = await page.evaluate(() => {
    const target = [...document.querySelectorAll('*')].find(el => el.children.length === 0 && (el.textContent ?? '').startsWith('Found it'));
    if (target === undefined) return 'no row named Found it';
    let node: HTMLElement | null = target.parentElement;
    while (node !== null && !(node.scrollHeight > node.clientHeight + 2 && /(auto|scroll)/u.test(getComputedStyle(node).overflowY)))
      node = node.parentElement;
    if (node === null) return 'no scroller';
    const before = node.scrollTop;
    node.scrollTop = Math.max(0, before - 16);
    return `scroller ${node.tagName} ${before} -> ${node.scrollTop}`;
  });
  note(`TIDY chat: ${moved}`);
  await page.waitForTimeout(300);
};

/** One state on one screen: opened as a person opens it, measured, shot. */
const shoot = async (kind: 'lap' | 'ph', variant: Variant, mode: Mode): Promise<void> => {
  const which = baseOf(variant);
  const wide = variant === 'terminalwide' || variant === 'browserwide';
  const detail = variant === 'netdetail';
  const origin = server?.origin ?? '';
  const stem = stemOf(variant);
  const file = `${stem}-${kind}-${mode}`;
  const phone = kind === 'ph';
  const width = wide ? WIDE_W : LAP_W;
  const context = await paintContext(
    browser,
    phone ? { mode, width: PH_W, height: PH_H, touch: true } : { mode, width, height: LAP_H, touch: false },
  );
  let diag: Page | undefined;
  try {
    await block(context, origin);
    if (which === 'network') await context.addInitScript(SAVING_DATA);
    const more = which === 'browser' ? { stuck: 'ask' } : {};
    const { page, errors } = await openApp(context, origin, mode, pathOf(which), readyOf(which), more);
    diag = page;
    await page.waitForTimeout(1500);
    if (!phone) await listAll(page);
    if (which === 'terminal') {
      try {
        await openTab(page, 'Console', phone);
      } catch (error) {
        if (!phone || !String(error).includes('no phone tab named')) throw error;
        // THE PHONE OFFERS NO CONSOLE TAB at the base (its strip lists Chat, Topic and the page): say so, shoot nothing.
        note(`NOT SHOT ${file}: ${String(error).slice(0, 300)}`);
        return;
      }
      if (wide) await expandSide(page);
      await page.waitForSelector('[data-workspace-console] pre', { timeout: 60_000 });
      await page.waitForFunction(
        () => ((document.querySelector('[data-workspace-console] pre')?.textContent ?? '').includes('14 pass')),
        null,
        { timeout: 60_000 },
      );
      await page.waitForTimeout(1800);
    } else if (which === 'browser') {
      await openTab(page, 'Sign in', phone);
      if (wide) await expandSide(page);
      await page.waitForSelector('.fy-remote-browser-canvas', { timeout: 60_000 });
      await feedFrame(page, file);
      await page.locator('[data-browser-trigger="chip"]').first().click();
      await page.waitForSelector('[data-browser-chip-detail]', { timeout: 15_000 });
      await page.waitForTimeout(600);
    } else if (which === 'connection') {
      const details = page.locator('[data-connection-details-toggle]');
      if ((await details.count()) > 0) {
        await details.first().click();
        await page.waitForTimeout(800);
      }
    } else if (which === 'network') {
      if (phone && (await page.locator('[data-link-indicator-button]').count()) === 0) {
        await page.locator('button[aria-label^="Menu"]').first().click({ timeout: 10_000 });
        await page.waitForSelector('.fy-drawer--overlay', { timeout: 20_000 });
        // the list's segments arrive a moment after the drawer itself: wait for the All segment, then tap it
        await page.waitForSelector('.fy-drawer [data-sbar-filter="all"]', { timeout: 20_000 });
        await page.waitForTimeout(700);
        await listAll(page);
        note(`PHONE drawer: All tapped, segments now ${await page.evaluate(() => [...document.querySelectorAll('.fy-drawer [data-sbar-filter]')].map(el => (el.textContent ?? '').trim() + (el.getAttribute('aria-pressed') === 'true' || el.getAttribute('aria-selected') === 'true' || el.getAttribute('data-active') !== null ? '*' : '')).join(' | '))}`);
      }
      await page.waitForSelector('[data-link-indicator-button]', { timeout: 30_000 });
      await page.locator('[data-link-indicator-button]').first().click();
      await page.waitForSelector('[data-link-indicator-panel]', { timeout: 15_000 });
      if (detail) {
        await page.locator('[data-link-indicator-info]').first().click();
        await page.waitForSelector('[data-link-indicator-detail]', { timeout: 15_000 });
      }
      await page.waitForTimeout(600);
    }
    if (!phone) await page.addStyleTag({ content: NO_STOP });
    await page.waitForTimeout(500);
    if (!phone && !wide && (which === 'terminal' || which === 'browser')) await tidyChat(page);
    await noteList(page, file);
    await noteSite(page, which, file);
    let clip: { x: number; y: number; width: number; height: number };
    if (phone) {
      // The Console is typed into at the foot of the screen, so its picture runs from a gap down to the foot; every other screen
      // shows its top (the bar, the notice, the card).
      const cut = await phoneCut(page, which === 'terminal' ? 'bottom' : 'top', PH_MAX);
      clip = { x: 0, y: cut.top, width: PH_W, height: cut.bottom - cut.top };
      if (which === "connection") {
        // End at the foot of the last whole paragraph of the card that fits, so no sentence is cut in two.
        const end = await page.evaluate(({ top, limit }: { top: number; limit: number }) => {
          const bottoms = [...document.querySelectorAll("[data-connection-preference] p")]
            .map(p => p.getBoundingClientRect().bottom)
            .filter(b => b > top + 120 && b <= top + limit);
          return bottoms.length === 0 ? null : Math.ceil(Math.max(...bottoms) + 10);
        }, { top: cut.top, limit: PH_MAX });
        if (end !== null) clip = { x: 0, y: cut.top, width: PH_W, height: end - cut.top };
      }
      if (which === "network") {
        // The drawer lies over a dimmed page: the picture ends at the drawer's own right edge, so no dark strip shows beside it.
        const right = await page.evaluate(() => Math.floor(document.querySelector(".fy-drawer")?.getBoundingClientRect().right ?? 0));
        if (right > 200 && right < PH_W) clip = { ...clip, width: right };
        note(`NETWORK ph: drawer right edge ${right}, picture width ${clip.width}`);
      }
      note(`PHONE ${file}: from ${cut.top} to ${cut.bottom} (${cut.bottom - cut.top} css tall): ${cut.why}`);
    } else clip = { x: 0, y: 0, width, height: LAP_H };
    await shootWindow(context, page, file, clip);
    if (phone) await shootWindow(context, page, `x-${stem}-ph-whole-${mode}`, { x: 0, y: 0, width: PH_W, height: PH_H });
    await noteLook(page, file, errors);
    note(`SHOT ${file} done`);
  } catch (error) {
    // A first run of a new scene is a diagnosis: leave a picture and the page's own words, then fail as before.
    note(`FAIL ${file}: ${String(error).slice(0, 700)}`);
    if (diag !== undefined) {
      try {
        await writeFile(join(OUT, `diag-${file}.png`), await diag.screenshot());
        note(
          `DIAG ${file} page words: ${(await diag.evaluate(() => (document.body.innerText ?? '').replace(/\s+/gu, ' ').trim().slice(0, 900)))}`,
        );
        note(`DIAG ${file} url ${diag.url().slice(0, 200)}`);
      } catch (inner) {
        note(`DIAG ${file} not taken: ${String(inner).slice(0, 200)}`);
      }
    }
    throw error;
  } finally {
    await context.close();
  }
};

describe('round 9 part 3: see what your agent sees', () => {
  for (const site of [...SITES, 'netdetail', 'terminalwide', 'browserwide', 'card'] as const)
    for (const mode of ['light', 'dark'] as const) {
      it(`lap ${site} ${mode}`, async () => {
        if (!wantSite(site) || !wantSize('lap')) return;
        if (site === 'card') {
          await shootCard(mode);
          return;
        }
        if (failure !== '') throw new Error(failure);
        await shoot('lap', site, mode);
      }, 280_000);
      it(`ph ${site} ${mode}`, async () => {
        if (!wantSite(site) || !wantSize('ph') || site === 'card' || site === 'terminalwide' || site === 'browserwide') return;
        if (failure !== '') throw new Error(failure);
        await shoot('ph', site, mode);
      }, 280_000);
    }
});
