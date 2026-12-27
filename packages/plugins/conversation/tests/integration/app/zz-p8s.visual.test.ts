/**
 * THROWAWAY (never merged): ROUND 8, part 1 SCENES 2 TO 4 IN THE BIG WINDOW, in PAINT.
 *
 * THE REAL APP (the real `App` over the real `generated.surfaces`, served as the app's own test support serves it) over the story's fake
 * machine (`packages/app/tests/integration/fixtures/zz-p8s-scene.tsx`: five different ferrets of two projects, all idle).
 * No kit guard and no kit paper: the app wears Paint by itself from `?style=paint&palette=watercolour&mode=…`.
 *
 *   p1w-chart-lap-<mode>          the window: Kai's chat with the tokens chart (an answer holding a fy-render chart)
 *   p1w-diff-lap-<mode>           the window: the file view of src/login/form.ts in diff mode instead of the chat
 *   p1w-voice-lap-<mode>          the window: the chat with the message box LISTENING (live wave; one short earlier turn above)
 *   p1w-voice-speak-lap-<mode>    the window: the reply is read aloud ("Reading the reply" chip with Stop)
 *   p1w-<name>-ph-<mode>          the phone screen of the same state, 340 css wide, at most 420 css tall
 *   x-…                           spares: the whole tall phone screen, to look at
 *   prev-light-… / prev-dark-…    the same picture flattened over the page's light / dark colour, only to LOOK at
 *
 * TWO THINGS ARE DONE BY HAND, said in FINAL.md: (1) the list is put on "All" by a click, as a person taps it (one row is an agent);
 * (2) the Stop button beside "Your turn" is hidden by ONE CSS line (`NO_STOP`): today's app draws it there for every running ferret, and the
 * owner's word is no Stop. The list is the window helper's (pipeline/p8W), copied word for word.
 *
 * Voice mode's state is put into the page's REAL voice-mode store by this test (start, setStatus, setDrafts, setLevel): the store the
 * Talk button, the reading panel and the composer slot read. The page's call board is then told that no call is live, so the page's
 * call host runs no microphone and no stream; the reading chip is the panel's own, told that a reading is on. No microphone, no
 * sound, nothing is recorded or played.
 *
 * Proof lines go to `<FY_TRIAL_DIR>/measure.txt`. `FY_SITE_ONLY=lap,ph,diff,voice,speak,chart` narrows a run.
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

const SCENE = resolve(packageRoot, '../../../../../app/tests/integration/fixtures/zz-p8s-scene.tsx');
const PACK = resolve(packageRoot, '../../../../../app/src/theme/packs/style/paint');
const CSS = 'html,body{margin:0}body{padding:0}';
/** The owner's word for the head of the chat: "Your turn" only. TODAY'S APP DRAWS STOP beside it on a laptop (`FerretLifecycle`:
 * stoppable = !compact && state !== 'stopped'); one CSS line hides it, as the window helper's pictures do. */
const NO_STOP = '[data-ferret-stop]{display:none !important}';

/** The landing page rounds a window picture at 14 css px (`stage.css`: `.winw img { border-radius: 14px }`) and adds the shadow itself. */
const RADIUS = 14;
const LAP_W = 860;
const LAP_H = 620;
const PH_W = 340;
/** The phone window a tall state is shot in (its foot is cut out, as round 7 did). */
const PH_TALL = 740;
const PH_MAX = 420;
/** The phone chart is shot in a window this tall, so the app draws the WHOLE small chart (its height ceiling follows the window) with the first line of the answer above it. */
const PH_CHART = 760;
const FILE = 'src/login/form.ts';
type View = 'chart' | 'diff' | 'voice' | 'speak';
const VIEWS: readonly View[] = ['chart', 'diff', 'voice', 'speak'];
const NAME: Readonly<Record<View, string>> = { chart: 'p1w-chart', diff: 'p1w-diff', voice: 'p1w-voice', speak: 'p1w-voice-speak' };
const GROUND: Readonly<Record<Mode, string>> = { light: '#faf5ec', dark: '#14152c' };

let browser: Browser;
let directory = '';
let server: PaintServer | undefined;
let built: Built | undefined;
let failure = '';

beforeAll(async () => {
  browser = await sharedChromium();
  await mkdir(OUT, { recursive: true });
  directory = await mkdtemp(join(tmpdir(), 'ferretry-site-p8s-'));
  try {
    built = await buildScene(packageRoot, join(directory, 'p8s'), SCENE);
    note(`BUILT p8s: ${SCENE}`);
  } catch (error) {
    failure = String(error);
    note(`BUILD FAILED p8s: ${String(error).slice(0, 2400)}`);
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
  readonly textScale: string;
  readonly frameAttrs: readonly string[];
  readonly drawer: Box | null;
  readonly drawerClass: string;
  readonly list: Box | null;
  readonly listText: string;
  readonly listRows: readonly Row[];
  readonly main: Box | null;
  readonly scroller: Box | null;
  readonly content: Box | null;
  readonly overflow: number;
  readonly rows: readonly Row[];
  readonly input: Box | null;
  readonly controls: Box | null;
  readonly chip: Box | null;
  readonly chart: Box | null;
  readonly diffLines: readonly string[];
  readonly diffBox: Box | null;
  readonly fonts: string;
  readonly smallest: string;
  readonly stops: number;
  readonly unanswered: readonly string[];
}

const fmt = (b: Box | null): string => (b === null ? '-' : `${b.w.toFixed(1)}x${b.h.toFixed(1)} at ${b.x.toFixed(1)},${b.y.toFixed(1)} (right ${(b.x + b.w).toFixed(1)}, bottom ${(b.y + b.h).toFixed(1)})`);

const measure = (page: Page): Promise<Measured> =>
  page.evaluate(() => {
    const box = (el: Element | null): { x: number; y: number; w: number; h: number } | null => {
      if (el === null) return null;
      const b = el.getBoundingClientRect();
      return { x: b.left, y: b.top, w: b.width, h: b.height };
    };
    const flat = (words: string): string => words.replace(/\s+/gu, ' ').trim();
    const drawer = document.querySelector('.fy-drawer');
    const list = document.querySelector('.fy-drawer__list');
    const main = document.querySelector('.fy-main');
    const frame = document.querySelector('.fy-frame');
    const content = document.querySelector('.fy-transcript-content');
    const scroller = content?.closest('.fy-transcript') ?? content?.parentElement ?? null;
    const withText = (el: Element, depth: number): string =>
      depth > 3 || el.children.length === 0
        ? flat(el.textContent ?? '')
        : [...el.children].map(child => withText(child, depth + 1)).find(words => words !== '') ?? '';
    const listRows =
      list === null
        ? []
        : ([...list.querySelectorAll('a, [role="link"], li, button')] as HTMLElement[])
            .filter(el => el.querySelector('a, [role="link"], li, button') === null)
            .map(el => {
              const b = box(el);
              return { text: flat(el.textContent ?? '').slice(0, 40), ...(b === null ? { x: 0, y: 0, w: 0, h: 0 } : b) };
            });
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
    const diff = document.querySelector('.kt-fs-diff-line')?.closest('.kt-fs-code') ?? document.querySelector('.kt-fs-code');
    return {
      window: [window.innerWidth, window.innerHeight],
      axes: `${document.documentElement.dataset.style ?? '-'}/${document.documentElement.dataset.palette ?? '-'}/${document.documentElement.dataset.mode ?? '-'}`,
      textScale: document.documentElement.dataset.textScale ?? '',
      frameAttrs: frame === null ? [] : [...frame.attributes].map(at => at.name).filter(name => name.startsWith('data-')),
      drawer: box(drawer),
      drawerClass: drawer?.className ?? '',
      list: box(list),
      listText: flat(list?.innerText ?? '').slice(0, 300),
      listRows,
      main: box(main),
      scroller: box(scroller),
      content: box(content),
      overflow: scroller === null ? 0 : scroller.scrollHeight - scroller.clientHeight,
      rows:
        content === null
          ? []
          : ([...content.querySelectorAll('.fy-message, .fy-transcript-piece')] as HTMLElement[])
              .filter(el => el.querySelector('.fy-message, .fy-transcript-piece') === null)
              .map(el => {
                const b = box(el);
                return { text: `${el.className.toString().split(' ')[0] ?? ''}:${flat(el.textContent ?? '').slice(0, 26)}`, ...(b === null ? { x: 0, y: 0, w: 0, h: 0 } : b) };
              }),
      input: box(document.querySelector('[data-session-input]')),
      controls: box(document.querySelector('[data-voice-mode-controls]')),
      chip: box(document.querySelector('[data-auto-read]')),
      chart: box(document.querySelector('.fy-render-chart')),
      diffLines: [...document.querySelectorAll('.kt-fs-diff-line')].map(line => {
        const b = box(line);
        return `[${line.getAttribute('data-kind') ?? '?'}|${[...line.querySelectorAll('.kt-fs-gutter')].map(g => flat(g.textContent ?? '')).join(',')}|y ${b === null ? '-' : b.y.toFixed(1)} h ${b === null ? '-' : b.h.toFixed(1)}]${flat(line.textContent ?? '').slice(0, 40)}`;
      }),
      diffBox: box(diff),
      fonts: [...bySize].sort((a, b) => a[0] - b[0]).map(([size, count]) => `${size} x${count}`).join(', '),
      smallest: texts.sort((a, b) => a.size - b.size).slice(0, 24).map(one => `${one.size} "${one.words}"`).join(' | '),
      stops: ([...document.querySelectorAll('[data-ferret-stop]')] as HTMLElement[]).filter(b => b.getBoundingClientRect().width > 0).length,
      unanswered: ((window as unknown as { __fakeRequests?: string[] }).__fakeRequests ?? []).slice(0, 12),
    };
  });

const block = async (context: BrowserContext, origin: string): Promise<void> => {
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
};

/**
 * Voice mode ON for Kai, in the page's own voice-mode store. The store and the page's call board are read from the mounted Talk button's
 * React props (the button is passed both), so the app's own components draw from the one store they always read. The reading handle is
 * ONE object per state (a `useSyncExternalStore` snapshot must be cached).
 */
const feedVoice = (page: Page, view: 'voice' | 'speak'): Promise<string> =>
  page.evaluate(mode => {
    type AnyProps = Record<string, any>;
    const keyOf = (el: Element): string | undefined => Object.keys(el).find(name => name.startsWith('__reactFiber$'));
    let found: { store: any; board: any; ferretId: string } | undefined;
    const seen = new Set<unknown>();
    for (const el of document.querySelectorAll('button')) {
      const key = keyOf(el);
      if (key === undefined) continue;
      let fiber = (el as unknown as Record<string, any>)[key];
      for (let up = 0; fiber != null && up < 80; up += 1, fiber = fiber.return) {
        if (seen.has(fiber)) break;
        seen.add(fiber);
        const props = (fiber.memoizedProps ?? {}) as AnyProps;
        const store = props.store;
        const board = props.call?.board;
        if (
          typeof store?.start === 'function' &&
          typeof store?.setStatus === 'function' &&
          typeof store?.setDrafts === 'function' &&
          typeof store?.setLevel === 'function' &&
          typeof board?.live === 'function'
        ) {
          found = { store, board, ferretId: String(props.ferretId) };
          break;
        }
      }
      if (found !== undefined) break;
    }
    if (found === undefined) return 'NO STORE: the Talk button was not found';
    const { store, board, ferretId } = found;
    const readingOn = { stop: () => undefined };
    const readingOff = { stop: null };
    // The page's call host runs no call (no microphone, no stream), and this chat's reading is a stand-in's: the chip is the panel's own.
    board.live = () => undefined;
    board.ended = () => undefined;
    board.reading = (id: string) => (id !== ferretId ? undefined : mode === 'speak' ? readingOn : readingOff);
    store.start(ferretId, 'Studio Mac');
    store.setStatus(
      ferretId,
      mode === 'speak'
        ? { state: 'listening', voice: 'machine', sentence: 'Listening. The machine is reading the reply.' }
        : { state: 'listening', voice: 'none', sentence: 'Listening.' },
    );
    if (mode !== 'speak') store.setDrafts(ferretId, [{ turn: 1, text: 'And add a reset link?', final: false }]);
    let tick = 0;
    window.setInterval(() => {
      tick += 1;
      const swell = 0.3 + 0.7 * Math.max(0, Math.sin(tick / 23));
      const level =
        mode === 'speak'
          ? 0.02 + 0.03 * Math.abs(Math.sin(tick / 4))
          : swell * (0.18 + 0.82 * Math.abs(Math.sin(tick / 1.9) * Math.cos(tick / 0.61)));
      store.setLevel(ferretId, Math.min(1, level));
    }, 50);
    return `voice mode on for "${ferretId}" (${mode}); board live/ended/reading replaced`;
  }, view);

/** Whether a selector appears in `ms`; never throws. */
const appears = async (page: Page, selector: string, ms: number): Promise<boolean> => {
  try {
    await page.waitForSelector(selector, { timeout: ms });
    return true;
  } catch {
    return false;
  }
};

/** What the page shows when a wait failed: the facts in `measure.txt`, and a small picture `FAIL-<name>.jpg`. */
const diag = async (page: Page, name: string, errors: readonly string[]): Promise<void> => {
  const info = await page
    .evaluate(() => {
      const flat = (words: string): string => words.replace(/\s+/gu, ' ').trim();
      return {
        url: `${window.location.pathname}${window.location.search.slice(0, 60)}`,
        charts: [...document.querySelectorAll('[data-fy-render-chart]')].map(el => el.getAttribute('data-fy-render-chart')),
        renders: document.querySelectorAll('[data-fy-render]').length,
        transcript: flat(document.querySelector('.fy-transcript')?.innerText ?? '').slice(0, 260),
        main: flat(document.querySelector('.fy-main')?.innerText ?? '').slice(0, 260),
        side: flat(document.querySelector('[data-slot="ferret.side"]')?.innerText ?? '').slice(0, 260),
        buttons: [...document.querySelectorAll('button')]
          .map(el => flat((el.getAttribute('aria-label') ?? el.getAttribute('title') ?? el.textContent ?? '')))
          .filter(words => words !== '')
          .slice(0, 70),
        unanswered: ((window as unknown as { __fakeRequests?: string[] }).__fakeRequests ?? []).slice(0, 14),
      };
    })
    .catch(error => ({ url: `the page cannot be read: ${String(error).slice(0, 120)}` }));
  note(`DIAG ${name}: ${JSON.stringify(info).slice(0, 3000)}`);
  if (errors.length > 0) note(`DIAG-ERRORS ${name}: ${[...new Set(errors)].slice(0, 4).join(' | ').slice(0, 900)}`);
  await page.screenshot({ path: join(OUT, `FAIL-${name}.jpg`), type: 'jpeg', quality: 50 }).catch(() => undefined);
};

const SWITCH = `[aria-label^="Show git diff for ${FILE}"]`;

/**
 * The file view, as a person gets to it: first the app's own address (`?file=<path>`: the page brings the Files panel on screen and
 * the file opens as its own tab), on the ferret's home and on its chat; if neither opens it, by hand: the side column, its Files
 * tab, the folder, the folder, the file. Then the diff switch.
 */
const openDiff = async (page: Page, origin: string, query: URLSearchParams, errors: string[], mode: Mode): Promise<void> => {
  for (const [step, path] of [
    ['a', '/d/ws/ferrets/kai'],
    ['b', '/d/ws/ferrets/kai/chat'],
  ] as const) {
    await page.goto(`${origin}${path}?${query}`);
    if (await appears(page, SWITCH, 20_000)) {
      note(`OPEN diff ${mode}: the file opened from the address ${path}`);
      break;
    }
    await diag(page, `diff-${mode}-${step}`, errors);
    if (step === 'b') {
      // By hand: the side column, its Files tab, the folder, the folder, the file.
      const steps: readonly (readonly [string, string])[] = [
        ['[data-side-toggle]', ''],
        [`[data-slot="ferret.side"] :text-is("Files")`, `[aria-label^="Open folder src"]`],
        ['[aria-label^="Open folder src"]', `[aria-label^="Open folder login"]`],
        ['[aria-label^="Open folder login"]', `[aria-label^="Open file form.ts"]`],
        ['[aria-label^="Open file form.ts"]', SWITCH],
      ];
      for (const [press, next] of steps) {
        try {
          await page.locator(press).first().click({ timeout: 6000 });
          if (next !== '') await page.waitForSelector(next, { timeout: 10_000 });
        } catch (error) {
          note(`HAND diff ${mode}: "${press}" -> "${next}": ${String(error).slice(0, 200)}`);
          break;
        }
      }
      if (await appears(page, SWITCH, 8000)) {
        note(`OPEN diff ${mode}: the file opened by hand`);
        break;
      }
      await diag(page, `diff-${mode}-hand`, errors);
      throw new Error('the file view did not open');
    }
  }
  // Wide screens: the tab row's own Expand gives the file the whole column, so the file stands where the chat was.
  const expand = page.locator('[data-side-expand="off"]');
  const expandable = await expand.count();
  if (expandable > 0) {
    await expand.first().click();
    await page.waitForTimeout(900);
  }
  note(`OPEN diff ${mode}: Expand found ${expandable}, pressed ${expandable > 0}`);
  try {
    await settled(page, { within: 20_000 });
  } catch (error) {
    note(`SETTLE diff ${mode}: ${String(error).slice(0, 240)}`);
  }
  await page.locator(SWITCH).first().click();
  if (!(await appears(page, '.kt-fs-diff-line', 20_000))) {
    await diag(page, `diff-${mode}-switch`, errors);
    throw new Error('the diff switch was pressed and no diff row appeared');
  }
  await page.waitForTimeout(1200);
  note(`OPEN diff ${mode}: the diff switch pressed, ${await page.locator('.kt-fs-diff-line').count()} diff rows`);
};

/** Opens one state of the story and waits until it is still; says what it could not wait for. */
const open = async (
  context: BrowserContext,
  origin: string,
  mode: Mode,
  view: View,
  listShown: boolean,
  more: Readonly<Record<string, string>> = {},
): Promise<{ readonly page: Page; readonly errors: string[]; readonly missed: string }> => {
  const errors: string[] = [];
  let missed = '';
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
    who: 'claude',
    ...more,
  });
  if (view === 'diff') {
    query.set('file', FILE);
    await openDiff(page, origin, query, errors, mode);
  } else {
    if (view !== 'chart') query.set('talk', view === 'speak' ? 'speak' : 'listen');
    await page.goto(`${origin}/d/ws/ferrets/kai/chat?${query}`);
    if (!(await appears(page, '[data-composer-send]', 60_000))) {
      await diag(page, `${view}-${mode}-load`, errors);
      throw new Error('the chat did not open');
    }
    try {
      await settled(page, { within: 20_000 });
    } catch (error) {
      note(`SETTLE ${view} ${mode}: ${String(error).slice(0, 240)}`);
    }
    if (view === 'chart') {
      if (await appears(page, '[data-fy-render-chart="drawn"]', 25_000)) {
        await page.evaluate(() => {
          document.getAnimations().forEach(animation => {
            try {
              animation.finish();
            } catch {
              /* an endless one */
            }
          });
          (document.activeElement as HTMLElement | null)?.blur?.();
        });
        await page.waitForTimeout(4500);
        note(`OPEN chart ${mode}: the chart is drawn`);
      } else {
        missed = 'the chart is not drawn';
        await diag(page, `chart-${mode}`, errors);
      }
    } else {
      const fed = await feedVoice(page, view);
      const controls = await appears(page, '[data-voice-mode-controls]', 15_000);
      const chip = view === 'speak' ? await appears(page, '[data-auto-read]', 12_000) : true;
      await page.waitForTimeout(2000);
      note(`OPEN ${view} ${mode}: ${fed}; voice controls ${controls}, reading chip ${chip}`);
      if (!controls || !chip) {
        missed = `voice controls ${controls}, reading chip ${chip}`;
        await diag(page, `${view}-${mode}`, errors);
      }
    }
  }
  // The list is put on "All" by a click, as a person taps it (one row is an agent); the Stop button beside "Your turn" is hidden by one CSS line.
  // Every row of this list is interactive, so the list's own first segment already shows all five: nothing is clicked.
  const allSeg = page.locator('.fy-drawer [data-sbar-filter="all"]');
  const segments = await allSeg.count();
  if (segments > 0) {
    await allSeg.first().click();
    await page.waitForTimeout(800);
  }
  await page.addStyleTag({ content: NO_STOP });
  await page.waitForTimeout(400);
  note(`ONPAGE ${view} ${mode}: "All" segment found ${segments}, clicked ${segments > 0}; Stop hidden by one CSS line`);
  await page.evaluate(() => document.fonts.ready);
  return { page, errors, missed };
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
        const corner = ctx.getImageData(0, 0, 1, 1).data[3];
        const edge = ctx.getImageData(0, Math.floor(h / 2), 1, 1).data[3];
        const middle = ctx.getImageData(Math.floor(w / 2), Math.floor(h / 2), 1, 1).data[3];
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
      `SIZE ${file} css ${out.w / 2}x${out.h / 2} png ${out.w}x${out.h} webp ${out.webp.length} B; ALPHA (0 to 255) corner ${out.corner}, left edge mid ${out.edge}, middle ${out.middle}; radius ${RADIUS} css px`,
    );
  } finally {
    await conv.close();
  }
};

const notePage = async (page: Page, file: string, errors: readonly string[]): Promise<void> => {
  note(`LOOK ${file}\n  ${await lookReport(page)}`);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  note(
    `PAGE ${file} window ${await page.evaluate(() => `${window.innerWidth}x${window.innerHeight}`)} overflow-x ${overflow} errors ${errors.length}${errors.length > 0 ? ` :: ${errors.slice(0, 3).join(' | ').slice(0, 500)}` : ''}`,
  );
};

const report = (g: Measured, file: string): void => {
  note(
    `LAYOUT ${file}: window ${g.window.join('x')}; frame ${g.frameAttrs.join(' ')}; text scale "${g.textScale}"; drawer ${fmt(g.drawer)} class "${g.drawerClass}"; list ${fmt(g.list)}; chat column ${fmt(g.main)}; transcript ${fmt(g.scroller)}, its content ${fmt(g.content)}, overflow ${g.overflow}; message box ${fmt(g.input)}; voice controls ${fmt(g.controls)}; reading chip ${fmt(g.chip)}; chart ${fmt(g.chart)}; diff code ${fmt(g.diffBox)}`,
  );
  note(`LIST ${file}: ${g.listText}`);
  note(`LIST-ROWS ${file}: ${g.listRows.map(row => `${row.text.slice(0, 30)} y${row.y.toFixed(1)} h${row.h.toFixed(1)}`).join(' | ')}`);
  note(`ROWS ${file}: ${g.rows.map(row => `${row.text.slice(0, 28)} y${row.y.toFixed(1)} h${row.h.toFixed(1)}`).join(' | ')}`);
  note(`DIFF-LINES ${file}: ${g.diffLines.join(' | ')}`);
  note(`FONTS ${file}: ${g.fonts}`);
  note(`SMALLEST ${file}: ${g.smallest}`);
  note(`UNANSWERED ${file}: ${g.unanswered.join(' ; ')}`);
};

/** THE LAPTOP WINDOW: the whole window at LAP_W x LAP_H. */
const laptop = async (view: View, mode: Mode): Promise<void> => {
  const origin = server?.origin ?? '';
  const context = await paintContext(browser, { mode, width: LAP_W, height: LAP_H, touch: false });
  try {
    await block(context, origin);
    const file = `${NAME[view]}-lap-${mode}`;
    let page: Page | undefined;
    let errors: string[] = [];
    let missed = '';
    try {
      ({ page, errors, missed } = await open(context, origin, mode, view, true));
      const shot = missed === '' ? file : `x-${file}-missed`;
      const g = await measure(page);
      report(g, file);
      note(missed === '' ? `STATE ${file}: as asked` : `STATE ${file}: NOT AS ASKED (${missed}); the picture is written as ${shot}`);
      await shootWindow(context, page, shot, { x: 0, y: 0, width: LAP_W, height: LAP_H });
      await notePage(page, shot, errors);
      if (view === 'diff') {
        // A SPARE: the narrowest window in which the real app can give the file the whole column (a 240 px drawer and a row of 720),
        // with the tab row's own Expand pressed. Below a row of 720 the app stacks the file under the chat.
        const wide = 960;
        await page.setViewportSize({ width: wide, height: LAP_H });
        await page.waitForTimeout(1500);
        const expand = page.locator('[data-side-expand="off"]');
        const found = await expand.count();
        if (found > 0) {
          await expand.first().click();
          await page.waitForTimeout(1200);
        }
        report(await measure(page), `x-p1w-diff-lap-${mode}-w${wide}`);
        note(`WIDE x-p1w-diff-lap-${mode}-w${wide}: Expand found ${found}, pressed ${found > 0}`);
        await shootWindow(context, page, `x-p1w-diff-lap-${mode}-w${wide}`, { x: 0, y: 0, width: wide, height: LAP_H });
      }
      if (mode === 'light' && missed === '') {
        // A SPARE at the app's own text size Large, to see what the largest size does to this window.
        await page.close();
        ({ page, errors, missed } = await open(context, origin, mode, view, true, { scale: 'large' }));
        note(`LARGE x-${file}-large: ${missed === '' ? 'as asked' : `NOT AS ASKED (${missed})`}`);
        await shootWindow(context, page, `x-${file}-large`, { x: 0, y: 0, width: LAP_W, height: LAP_H });
        await notePage(page, `x-${file}-large`, errors);
      }
    } catch (error) {
      note(`FAIL ${file}: ${String(error).slice(0, 700)}`);
      if (page !== undefined) await page.screenshot({ path: join(OUT, `FAIL-${file}.png`) }).catch(() => undefined);
      throw error;
    }
  } finally {
    await context.close();
  }
};

/** THE PHONE SCREEN at PH_W css wide, shot in a tall window: a picture is the foot of the screen from a row border, at most PH_MAX css tall. */
const phone = async (view: View, mode: Mode): Promise<void> => {
  const origin = server?.origin ?? '';
  const talking = view === 'voice' || view === 'speak';
  const height = view === 'chart' ? PH_CHART : PH_TALL;
  const context = await paintContext(browser, { mode, width: PH_W, height, touch: true });
  try {
    await block(context, origin);
    const file = `${NAME[view]}-ph-${mode}`;
    let page: Page | undefined;
    let errors: string[] = [];
    let missed = '';
    try {
      ({ page, errors, missed } = await open(context, origin, mode, view, false));
      const shot = missed === '' ? file : `x-${file}-missed`;
      const g = await measure(page);
      report(g, file);
      note(missed === '' ? `STATE ${file}: as asked` : `STATE ${file}: NOT AS ASKED (${missed}); the picture is written as ${shot}`);
      await shootWindow(context, page, `x-${file}-screen`, { x: 0, y: 0, width: PH_W, height });
      let clip: { x: number; y: number; width: number; height: number };
      if (view === 'diff') {
        // The head of the screen, whole code rows only: the picture ends at the last row that lies whole inside PH_MAX.
        let bottom = 0;
        const lines = await page.evaluate(() =>
          [...document.querySelectorAll('.kt-fs-diff-line')].map(line => {
            const b = line.getBoundingClientRect();
            return { top: b.top, bottom: b.bottom };
          }),
        );
        for (const line of lines) if (line.bottom <= PH_MAX) bottom = Math.max(bottom, line.bottom);
        if (bottom === 0) bottom = PH_MAX;
        clip = { x: 0, y: 0, width: PH_W, height: Math.ceil(Math.min(PH_MAX, bottom + 6)) };
      } else if (view === 'chart') {
        // From the first line of the answer down to the foot of the chart (its legend): the whole small chart, no message box.
        // The transcript is put at the answer's first line (a person scrolls to it), so the header and tab row do not lie over it.
        await page.evaluate(() => {
          const first = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && (e.textContent ?? '').trim().startsWith('Rex built most'));
          let scroller: Element | null = first?.parentElement ?? null;
          while (scroller !== null && !(scroller.scrollHeight > scroller.clientHeight + 4 && /(auto|scroll)/u.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement;
          if (first !== undefined && scroller !== null) scroller.scrollTop += first.getBoundingClientRect().top - (scroller.getBoundingClientRect().top + 14);
        });
        await page.waitForTimeout(600);
        const m = await page.evaluate(() => {
          const line = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && (e.textContent ?? '').trim().startsWith('Rex built most'));
          const chart = document.querySelector('.fy-render-chart');
          if (line === undefined || chart === null) return null;
          const legend = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && (e.textContent ?? '').trim().startsWith('Kai · lead'));
          const legendBottom = legend === undefined ? 0 : (legend.closest('li, div') ?? legend).getBoundingClientRect().bottom;
          return { top: line.getBoundingClientRect().top, bottom: Math.max(chart.getBoundingClientRect().bottom, legendBottom) };
        });
        if (m === null) throw new Error('the first line or the chart was not found');
        const y = Math.max(0, Math.floor(m.top - 10));
        clip = { x: 0, y, width: PH_W, height: Math.ceil(m.bottom + 8) - y };
      } else {
        // The foot of the screen: its message box and what lies whole above it inside PH_MAX.
        const limit = height - PH_MAX;
        let top = limit;
        if (talking) {
          // From the top of the live draft (listen) or of the reading chip (speak): the rows this state adds above the message box.
          const extraTop = await page.evaluate(prefix => {
            const column = document.querySelector('.fy-chat-input__column');
            if (column === null) return null;
            const el = [...column.querySelectorAll('*')].find(node => (node.textContent ?? '').trim().startsWith(prefix));
            return el === undefined ? null : Math.ceil(el.getBoundingClientRect().top - 12);
          }, view === 'speak' ? 'Reading' : 'And add a reset link');
          if (extraTop !== null && extraTop >= limit) top = extraTop;
          else if (extraTop !== null) note(`PHONE ${file}: the draft or chip starts at y ${extraTop}, above the limit ${limit}: the picture is the foot ${PH_MAX} css px`);
        } else {
          const whole = g.rows.filter(row => row.h > 0.5 && row.y >= limit && row.y + row.h <= height);
          const first = whole[0];
          if (first !== undefined) top = Math.ceil(first.y - 8);
        }
        clip = { x: 0, y: top, width: PH_W, height: height - top };
      }
      note(`PHONE ${file}: window ${g.window.join('x')}, picture from y ${clip.y} to ${clip.y + clip.height} (${clip.height} css tall)`);
      await shootWindow(context, page, shot, clip);
      await notePage(page, shot, errors);
    } catch (error) {
      note(`FAIL ${file}: ${String(error).slice(0, 700)}`);
      if (page !== undefined) await page.screenshot({ path: join(OUT, `FAIL-${file}.png`) }).catch(() => undefined);
      throw error;
    }
  } finally {
    await context.close();
  }
};

/** A LAPTOP WINDOW at the app's own text size Large (the largest it offers), the same window otherwise: files of their own (L-…). */
const laptopLarge = async (view: View, mode: Mode): Promise<void> => {
  const origin = server?.origin ?? '';
  const file = `L-${NAME[view]}-lap-${mode}`;
  const context = await paintContext(browser, { mode, width: LAP_W, height: LAP_H, touch: false });
  try {
    await block(context, origin);
    const { page, errors, missed } = await open(context, origin, mode, view, true, { scale: 'large' });
    report(await measure(page), file);
    note(`LARGE ${file}: ${missed === '' ? 'as asked' : `NOT AS ASKED (${missed})`}`);
    await shootWindow(context, page, file, { x: 0, y: 0, width: LAP_W, height: LAP_H });
    await notePage(page, file, errors);
  } finally {
    await context.close();
  }
};

describe('round 8: scenes 2 to 4 in the big window, in Paint', () => {
  for (const view of VIEWS)
    for (const mode of ['light', 'dark'] as const) {
      it(`large lap ${view} ${mode}`, async () => {
        if (!want('largelap')) return;
        if (failure !== '') throw new Error(failure);
        await laptopLarge(view, mode);
      }, 240_000);
    }
  for (const view of VIEWS)
    for (const mode of ['light', 'dark'] as const) {
      it(`lap ${view} ${mode}`, async () => {
        if (!want('lap', view)) return;
        if (failure !== '') throw new Error(failure);
        await laptop(view, mode);
      }, 240_000);
    }
  for (const view of VIEWS)
    for (const mode of ['light', 'dark'] as const) {
      it(`ph ${view} ${mode}`, async () => {
        if (!want('ph', view)) return;
        if (failure !== '') throw new Error(failure);
        await phone(view, mode);
      }, 240_000);
    }
});
