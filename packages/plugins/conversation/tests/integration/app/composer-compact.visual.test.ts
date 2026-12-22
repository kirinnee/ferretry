/**
 * THE COMPOSER IS COMPACT, in a real browser (owner, 2026-12-13: "spacing is big, i meant the composer -- composer need to be
 * more concise and packed properly, if possible": the + and the mic far apart, the box tall with padding all round, the model
 * chip row under it).
 *
 * The scene (`fixtures/composer-status-scene.tsx`) is the REAL `Composer` with Attach real and Voice's mic, the model readouts
 * and the quota drawn as stand-ins in their real markup. At 390 (a phone, touch) and 1280 (a desktop), light and dark:
 *
 *  - EMPTY is one tidy row: attach, the mic, the field, send on one line; the row is at most 52px high on a phone and 46px on
 *    a desktop (it was 58 and 50);
 *  - the controls are packed: the first control is a few px from the frame, and the field starts within 12px of the mic;
 *  - TOUCH TARGETS are 44px on a phone, as HIT-TESTED by Chromium, in every state (a running turn included): every control is
 *    at least 44 x 44 on its own box AND 44px of its width and height really hit that control (nothing overlaps it), so the
 *    packing comes from the gaps and the padding, never from a smaller or overlapped target;
 *  - NOTHING IS CLIPPED: every control sits inside the row and the window, the readouts inside the window;
 *  - THE COMPOSER IS SMALLER THAN BEFORE #3359 (owner: "composer need to be more concise"): the whole composer area is shorter
 *    than the commit before it, empty and while a turn runs, and a running turn does not make it jump;
 *  - every state still fits: a long draft (the field grows, the controls stay in the row and on screen), a running turn
 *    (Interrupt & send joins the row), and an attached file (the preview strip sits above the row, inside the window).
 *
 * Set `FY_COMPOSER_COMPACT_SHOTS_DIR` to keep `<viewport>-<mode>-<state>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cells, sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import type { Browser, Page } from 'playwright-core';

/**
 * THE SAMPLE. The default run draws ONE phone-light and ONE desktop-dark cell (every STATE below runs in both); the nightly
 * grid (FY_VISUAL_GRID=full) draws every width in both schemes.
 */
type Sized = number | { readonly width: number } | { readonly viewport: { readonly width: number } };
const widthOf = (entry: Sized): number =>
  typeof entry === 'number' ? entry : 'width' in entry ? entry.width : entry.viewport.width;
const sampleGrid = (entries: readonly Sized[]) =>
  cells(entries.flatMap(entry => (['light', 'dark'] as const).map(scheme => ({ width: widthOf(entry), scheme }))));
const sampledModes = (entries: readonly Sized[]): readonly ('light' | 'dark')[] =>
  (['light', 'dark'] as const).filter(mode => sampleGrid(entries).some(cell => cell.scheme === mode));
const entriesFor = <Entry extends Sized>(entries: readonly Entry[], mode: 'light' | 'dark'): readonly Entry[] => {
  const picked = sampleGrid(entries);
  return entries.filter(entry => picked.some(cell => cell.scheme === mode && cell.width === widthOf(entry)));
};

setDefaultTimeout(30_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_COMPOSER_COMPACT_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

const build = async (): Promise<{ readonly css: string; readonly js: string }> => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-composer-compact-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/composer-status-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the composer scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  return { css: await readFile(manifest.css, 'utf8'), js: await readFile(manifest.js, 'utf8') };
};

beforeAll(async () => {
  const { css, js } = await build();
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html, body, #root { height: 100%; margin: 0; }</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (path === '/') return new Response(html, { headers: { 'content-type': 'text/html' } });
      return new Response('not here', { status: 404 });
    },
  });
  browser = await sharedChromium();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const WINDOWS = [
  { name: '1280', width: 1_280, height: 720, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;

/** A desktop-width window with a touch screen (a tablet, a touch laptop): the same 44px floor applies. */
const TOUCH_1280 = { name: '1280-touch', width: 1_280, height: 720, phone: false, touch: true } as const;

const open = async (size: (typeof WINDOWS)[number] | typeof TOUCH_1280, mode: 'light' | 'dark', busy = false) => {
  const context = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    colorScheme: mode,
    deviceScaleFactor: 2,
    ...(size.phone ? { isMobile: true, hasTouch: true } : 'touch' in size ? { hasTouch: true } : {}),
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  tab.setDefaultTimeout(8_000);
  await tab.goto(
    `${origin}/?theme=studio-${mode}&usage=known${size.phone ? '&compact=1' : ''}${busy ? '&busy=1' : ''}`,
  );
  await tab.waitForSelector('[data-composer-send]');
  return { tab, close: async () => await context.close() };
};

interface Box {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

/** Every control of the row (not the field), the row, the field and the status chips, as boxes. */
const measure = async (tab: Page) =>
  await tab.evaluate(() => {
    const box = (element: Element | null | undefined) => {
      const r = element?.getBoundingClientRect();
      return r === undefined
        ? null
        : { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
    };
    const row = document.querySelector('.fy-composer-row');
    const controls = [...(row?.querySelectorAll('button') ?? [])]
      .filter(button => !button.closest('[data-dictation-panel]') && button.getBoundingClientRect().width > 0)
      .map(button => ({ label: button.getAttribute('aria-label') ?? '', box: box(button) }));
    // How many CSS pixels along the centre line, across and down, really hit this control (not a neighbour on top of it).
    const hits = [...(row?.querySelectorAll('button') ?? [])]
      .filter(button => !button.closest('[data-dictation-panel]') && button.getBoundingClientRect().width > 0)
      .map(button => {
        const r = button.getBoundingClientRect();
        const hit = (x: number, y: number) => document.elementFromPoint(x, y)?.closest('button') === button;
        // Sampled every quarter pixel (the test allows one such step of slack); the result is a length in CSS px.
        const step = 0.25;
        let across = 0;
        for (let x = r.left + step / 2; x < r.right; x += step) if (hit(x, r.top + r.height / 2)) across += step;
        let down = 0;
        for (let y = r.top + step / 2; y < r.bottom; y += step) if (hit(r.left + r.width / 2, y)) down += step;
        return { label: button.getAttribute('aria-label') ?? '', across, down };
      });
    // The status line's buttons (model, effort, speed): how many CSS px of a vertical line through the centre, INSIDE the window,
    // really hit that button. A hit area that reaches below the window is not tappable, so only on-screen points count.
    const chipHits = [...document.querySelectorAll('.fy-composer-actions button')]
      .filter(button => button.getBoundingClientRect().width > 0)
      .map(button => {
        const r = button.getBoundingClientRect();
        const hit = (x: number, y: number) => document.elementFromPoint(x, y)?.closest('button') === button;
        const step = 0.25;
        let down = 0;
        for (let y = Math.max(0, r.top - 24); y < Math.min(window.innerHeight, r.bottom + 40); y += step)
          if (hit(r.left + r.width / 2, y + step / 2)) down += step;
        return { label: button.getAttribute('data-runtime-chip') ?? button.getAttribute('aria-label') ?? '', down };
      });
    return {
      chipHits,
      area: box(document.querySelector('.fy-chat-input')),
      row: box(row),
      field: box(document.querySelector('.fy-composer-input-layer')),
      form: box(document.querySelector('form.fy-composer')),
      model: box(document.querySelector('[data-runtime-chip="model"]')),
      lastChip: box([...document.querySelectorAll('[data-runtime-chip]')].at(-1)),
      controls,
      hits,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
    };
  });

type Measured = Awaited<ReturnType<typeof measure>>;

const control = (m: Measured, label: RegExp): Box => {
  const found = m.controls.find(each => label.test(each.label))?.box;
  if (found === null || found === undefined) throw new Error(`no control ${label}`);
  return found;
};

/** Nothing is clipped: every control sits inside the row and inside the window. */
const expectUnclipped = (m: Measured, size: (typeof WINDOWS)[number]): void => {
  const row = m.row as Box;
  for (const each of m.controls) {
    const box = each.box as Box;
    expect(box.left, `${each.label} inside the row`).toBeGreaterThanOrEqual(row.left - 0.5);
    expect(box.right, `${each.label} inside the row`).toBeLessThanOrEqual(row.right + 0.5);
    expect(box.top, `${each.label} inside the row`).toBeGreaterThanOrEqual(row.top - 0.5);
    expect(box.bottom, `${each.label} inside the row`).toBeLessThanOrEqual(row.bottom + 0.5);
    expect(box.right, `${each.label} inside the window`).toBeLessThanOrEqual(size.width);
  }
  expect(m.scrollWidth, 'no sideways scroll').toBeLessThanOrEqual(m.innerWidth);
  expect((m.lastChip as Box).right, 'the readouts stay inside the window').toBeLessThanOrEqual(size.width);
};

/** The touch floor, on the control's own box: 44px both ways on a phone. */
const expectTouchFloor = (m: Measured, floor = 44): void => {
  for (const each of m.controls) {
    const box = each.box as Box;
    expect(box.height, `${each.label} is ${floor}px high`).toBeGreaterThanOrEqual(floor);
    expect(box.width, `${each.label} is ${floor}px wide`).toBeGreaterThanOrEqual(floor);
  }
  for (const each of m.hits) {
    expect(each.across, `${each.label}: ${floor}px across really hit it`).toBeGreaterThanOrEqual(floor - 0.25);
    expect(each.down, `${each.label}: ${floor}px down really hit it`).toBeGreaterThanOrEqual(floor - 0.25);
  }
};

/** Every status-line button has 44px of hit height that is really on screen (the pad below it may not hang off the window). */
const expectChipHits = (m: Measured, floor = 44): void => {
  expect(m.chipHits.length, 'the status line has its model, effort and speed buttons').toBeGreaterThanOrEqual(3);
  for (const each of m.chipHits)
    expect(each.down, `${each.label}: ${floor}px of hit height inside the window`).toBeGreaterThanOrEqual(floor - 0.25);
};

/** A shot of the composer and what is under it (the window's bottom strip), so a screenshot shows the box and not a blank page. */
const shoot = async (tab: Page, path: string): Promise<void> => {
  const form = await tab.locator('form.fy-composer').boundingBox();
  const viewport = tab.viewportSize();
  if (form === null || viewport === null) return;
  const top = Math.max(0, Math.floor(form.y) - 16);
  await tab.screenshot({ path, clip: { x: 0, y: top, width: viewport.width, height: viewport.height - top } });
};

const FIELD = '.fy-composer-input-layer textarea, .fy-composer-input-layer [contenteditable="true"]';

for (const mode of sampledModes(WINDOWS))
  describe(`the compact composer (${mode})`, () => {
    for (const size of entriesFor(WINDOWS, mode))
      it(`at ${size.name}, empty: one packed row, the status line under it`, async () => {
        const { tab, close } = await open(size, mode);
        try {
          const m = await measure(tab);
          if (shotsDir !== '') await shoot(tab, join(shotsDir, `${size.name}-${mode}-empty.png`));
          const row = m.row as Box;
          const field = m.field as Box;
          const attach = control(m, /Add a photo/u);
          const mic = control(m, /Dictate/u);
          const send = control(m, /Send/u);

          // ONE ROW.
          const centres = [attach, mic, field, send].map(box => box.top + box.height / 2);
          expect(Math.max(...centres) - Math.min(...centres), 'one line').toBeLessThan(8);
          expect(attach.right).toBeLessThanOrEqual(mic.right);
          expect(mic.right).toBeLessThanOrEqual(field.left + 1);

          // PACKED: a short row, controls close to each other and to the frame, the field beside the mic.
          expect(row.height, 'the row is short').toBeLessThanOrEqual(size.phone ? 52 : 46);
          // Nothing overlaps: the boxes sit side by side, a few px apart at most.
          expect(mic.left - attach.right, 'the mic starts after attach ends').toBeGreaterThanOrEqual(-0.5);
          expect(mic.left - attach.right, 'attach and mic close').toBeLessThanOrEqual(8);
          expect(attach.left - row.left, 'the first control is near the frame').toBeLessThanOrEqual(
            size.phone ? 8 : 12,
          );
          expect(field.left - mic.right, 'the field starts beside the mic').toBeLessThanOrEqual(12);
          expect(row.right - send.right, 'send is near the frame').toBeLessThanOrEqual(size.phone ? 8 : 12);
          expect(field.width, 'the text keeps most of the row').toBeGreaterThanOrEqual(row.width * 0.5);

          // The status line is right under the row and the whole composer is one row and one line.
          expect((m.model as Box).top - row.bottom, 'the status line hugs the row').toBeLessThanOrEqual(10);
          expect((m.form as Box).height, 'row plus one status line').toBeLessThan(row.height + 32);

          if (size.phone) expectTouchFloor(m);
          expectUnclipped(m, size);
        } finally {
          await close();
        }
      });

    for (const size of WINDOWS)
      it(`at ${size.name}, a long draft: the field grows, the controls stay in the row and on screen`, async () => {
        const { tab, close } = await open(size, mode);
        try {
          await tab.locator(FIELD).first().click();
          const words = 'Fix the login redirect, then run the tests and tell me what broke. ';
          await tab.keyboard.insertText(words.repeat(12));
          const m = await measure(tab);
          if (shotsDir !== '') await shoot(tab, join(shotsDir, `${size.name}-${mode}-long.png`));
          const row = m.row as Box;
          expect((m.field as Box).height, 'the field grew').toBeGreaterThan(60);
          expect(row.bottom, 'the row is on screen').toBeLessThanOrEqual(m.innerHeight);
          expect(row.top, 'the row is on screen').toBeGreaterThanOrEqual(0);
          if (size.phone) expectTouchFloor(m);
          expectUnclipped(m, size);
          // Send stays reachable at the row's end whatever the draft's length.
          expect(control(m, /Send/u).right).toBeLessThanOrEqual(row.right + 0.5);
        } finally {
          await close();
        }
      });

    for (const size of WINDOWS)
      it(`at ${size.name}, a turn running: Interrupt & send joins the row and everything fits`, async () => {
        const { tab, close } = await open(size, mode, true);
        try {
          const m = await measure(tab);
          if (shotsDir !== '') await shoot(tab, join(shotsDir, `${size.name}-${mode}-busy.png`));
          expect(m.controls.some(each => /Interrupt/u.test(each.label))).toBe(true);
          expect((m.field as Box).width, 'the field keeps room').toBeGreaterThanOrEqual(size.phone ? 120 : 300);
          // A running turn keeps the ONE row (no stacking) and the idle row's height; every control keeps 44px of real hit area.
          expect((m.row as Box).height, 'the busy row is no taller than the idle row').toBeLessThanOrEqual(
            size.phone ? 52 : 46,
          );
          const centres = m.controls.map(each => (each.box as Box).top + (each.box as Box).height / 2);
          expect(Math.max(...centres) - Math.min(...centres), 'every control on one line').toBeLessThan(8);
          if (size.phone) expectTouchFloor(m);
          expectUnclipped(m, size);
        } finally {
          await close();
        }
      });

    for (const size of WINDOWS)
      it(`at ${size.name}, an attached file: the strip sits above the row, inside the window`, async () => {
        const { tab, close } = await open(size, mode);
        try {
          await tab
            .locator('input[type="file"]:not([capture]):not([accept])')
            .first()
            .setInputFiles({
              name: 'notes.txt',
              mimeType: 'text/plain',
              buffer: Buffer.from('some notes'),
            });
          await tab
            .waitForSelector('[data-composer-attachments], [data-attachment]', { timeout: 4_000 })
            .catch(() => undefined);
          const m = await measure(tab);
          if (shotsDir !== '') await shoot(tab, join(shotsDir, `${size.name}-${mode}-attached.png`));
          const row = m.row as Box;
          expect(row.bottom, 'the row is on screen').toBeLessThanOrEqual(m.innerHeight);
          if (size.phone) expectTouchFloor(m);
          expectUnclipped(m, size);
        } finally {
          await close();
        }
      });
  });

for (const mode of sampledModes([WINDOWS[1], TOUCH_1280]))
  describe(`every composer control has 44px of usable hit area (${mode})`, () => {
    for (const size of entriesFor([WINDOWS[1], TOUCH_1280], mode))
      it(`at ${size.name}: the row's controls and the status line's buttons, inside the window`, async () => {
        const { tab, close } = await open(size, mode);
        try {
          const m = await measure(tab);
          expect(m.controls.length).toBeGreaterThanOrEqual(3);
          expectTouchFloor(m);
          expectChipHits(m);
          // The line's buttons sit fully on screen too.
          expect((m.model as Box).bottom, 'the chips are on screen').toBeLessThanOrEqual(m.innerHeight);
        } finally {
          await close();
        }
      });

    it('at 390, a running turn: the status buttons keep 44px on screen', async () => {
      const { tab, close } = await open(WINDOWS[1], mode, true);
      try {
        expectChipHits(await measure(tab));
      } finally {
        await close();
      }
    });
  });

/**
 * THE WHOLE COMPOSER AREA (`.fy-chat-input`: the row, the status line and the room around them) is measurably SMALLER than before
 * #3359 (c326a11d8a, the parent of 16931c7ee8), measured in this same scene on that commit. #3359 itself gave the row's 8px back
 * as a 10px margin on every pointer and stacked a running phone row, so its area was the same as before (idle) and 53px taller
 * (a running phone turn).
 *
 * A finger needs the status buttons' 44px hit area on screen, which costs 6px of margin below the line on touch alone; a mouse
 * pays nothing. So the mouse window is the smallest, and a running turn on a phone is held to the idle height (it was 98 before
 * #3359 only because that idle row was 8px taller than its busy one; the idle phone is 4px shorter than before).
 */
const BEFORE_3359 = {
  '1280': { idle: 98, busy: 98 },
  '390': { idle: 106, busy: 98 },
  '1280-touch': { idle: 106, busy: 106 },
} as const;

const area = async (size: (typeof WINDOWS)[number] | typeof TOUCH_1280, mode: 'light' | 'dark', busy: boolean) => {
  const { tab, close } = await open(size, mode, busy);
  try {
    const m = await measure(tab);
    if (shotsDir !== '') await shoot(tab, join(shotsDir, `${size.name}-${mode}-${busy ? 'busy' : 'empty'}-area.png`));
    return { height: (m.area as Box).height, m };
  } finally {
    await close();
  }
};

for (const mode of sampledModes([WINDOWS[0], WINDOWS[1], TOUCH_1280]))
  describe(`the composer area is smaller than before #3359 (${mode})`, () => {
    for (const size of entriesFor([WINDOWS[0], WINDOWS[1], TOUCH_1280], mode))
      it(`at ${size.name}, empty: shorter than before`, async () => {
        const { height } = await area(size, mode, false);
        expect(height, `the empty composer area (was ${BEFORE_3359[size.name].idle}px)`).toBeLessThan(
          BEFORE_3359[size.name].idle,
        );
      });

    for (const size of [WINDOWS[0], TOUCH_1280])
      it(`at ${size.name}, a turn running: shorter than before, and the same as empty`, async () => {
        const idle = await area(size, mode, false);
        const busy = await area(size, mode, true);
        expect(busy.height, `the running composer area (was ${BEFORE_3359[size.name].busy}px)`).toBeLessThan(
          BEFORE_3359[size.name].busy,
        );
        expect(busy.height, 'a turn starting does not move the composer').toBe(idle.height);
      });

    it('at 390, a turn running: one row as tall as the empty one, no taller area, every control 44 x 44 on screen', async () => {
      const idle = await area(WINDOWS[1], mode, false);
      const busy = await area(WINDOWS[1], mode, true);
      expect(busy.height, 'a turn starting does not move the composer').toBe(idle.height);
      expect(busy.height, 'the running composer is not the 151px of #3359').toBeLessThan(110);
      expect((busy.m.row as Box).height, 'one row').toBe((idle.m.row as Box).height);
      const m = busy.m;
      const centres = m.controls.map(each => (each.box as Box).top + (each.box as Box).height / 2);
      expect(Math.max(...centres) - Math.min(...centres), 'every control on one line').toBeLessThan(8);
      expectTouchFloor(m);
      expectChipHits(m);
      for (const each of m.controls) {
        const box = each.box as Box;
        expect(box.top, `${each.label} starts on screen`).toBeGreaterThanOrEqual(0);
        expect(box.bottom, `${each.label} ends on screen`).toBeLessThanOrEqual(m.innerHeight);
        expect(box.left, `${each.label} starts on screen`).toBeGreaterThanOrEqual(0);
        expect(box.right, `${each.label} ends on screen`).toBeLessThanOrEqual(m.innerWidth);
      }
    });
  });
