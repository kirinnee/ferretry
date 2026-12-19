/**
 * THE STEP FRAME'S BROWSER SWEEP, as a rig: `integration/step-frame-centred.visual.test.ts` (the blocking part: 1440, light) and
 * `realworld/step-frame-centred.visual.test.ts` (the full matrix: every width and both schemes) each call
 * {@link registerStepFrameCentred} with the part they run, the "Moving a matrix" shape of docs/standards/testing. The single
 * cases (a tall page, the phone keyboard, the heading) are one form factor each and run in both. Every assertion below is kept.
 *
 * Onboarding O1: the step frame is CENTRED BOTH WAYS (design s02), in a real browser over the frame's own scene
 * (`fixtures/step-frame-scene.tsx`).
 *
 *  1. GEOMETRY, at 390 / 768 / 1440 / 1860, light and dark, on a list page (600px column) and a single-question page (440px):
 *     `blockCentred` (0.40 +- 0.02 above / (above + below), 0 sideways), `actionsAttached` (32px under the content),
 *     `stepBarOverColumn` (the segments start and end over the column).
 *  2. A LONG PAGE scrolls from the top: both spacers collapse to 24px and the actions are stuck in view with `data-stuck`.
 *  3. THE KEYBOARD (`keyboardTopAligned`): a phone, a field focused, the visual viewport faked at 508px: the frame is 508px
 *     tall, top-aligned (<= 16px above the block), the field on screen and the actions above the keyboard; it lets go when
 *     the keyboard closes.
 *  4. THE HEADING STAYS: once the person acts, a page that changes height in place does not slide its heading.
 *  5. THE THEME MATRIX (owner add, &F8214): every style x its default palette x light + dark, at 390 and 1440, through the
 *     geometry above plus no sideways overflow, text contrast >= 4.5:1 and the keyboard focus ring (hard for every style;
 *     a LOUD style's contrast is a warning, `StyleEntry.loud`); and every palette on one style.
 *
 *  6. THE STEP BAR (onboarding O3, `bar-first` / `bar-middle` / `bar-last`): at 390 / 768 / 1440 / 1860, every style x its default
 *     palette x light + dark, the first, a middle and the last page of a run: Back is a 44 x 44 icon at the start of the bar (none on
 *     the first page) and never in the action row, one quiet Finish later at the end of the bar, ONE primary on the page, the words
 *     "Step n of m · <label> — next: <label>", the segments over the column with Back and Finish later on its two edges, and the
 *     bar before the content before the actions. Every look also runs the geometry, overflow, contrast and focus-ring checks above.
 *
 *  7. THE CHOICE LIST (onboarding O5a, `list` / `list-one` / `list-grid` / `list-loading` / `list-error` / `list-empty`): every row is
 *     44-88px tall, its value line is at most two lines, no pill or text leaves its row, the tick sits on the right, the rows share
 *     the column's edges; at 390 / 768 / 1440 / 1860, every style x its default palette x light + dark, through the same overflow,
 *     contrast and focus-ring checks; and each state (loading, error, empty, grid) at 390 and 1440 on Studio.
 *
 * `FY_STEP_FRAME_REPORT=<file>` writes the pass/fail table (markdown); `FY_STEP_FRAME_SHOTS_DIR=<dir>` keeps one PNG per
 * style (390 dark, 1440 light) and per geometry case.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { PALETTES, STYLES } from '../../../src/theme/catalog.ts';
import { sceneBuilder, sharedChromium } from '../../support/browser/index.ts';
import { walkFocusRings } from '../../support/browser/focus-ring.ts';
import { textContrast } from '../../support/browser/colour.ts';
import {
  actionsAttached,
  blockCentred,
  FAKE_VISUAL_VIEWPORT,
  keyboardTopAligned,
  stepBarOverColumn,
} from '../../support/browser/stepper-layout.ts';

/** The fixtures live beside the integration files; the rig sits one folder below them. */
const packageRoot = resolve(import.meta.dir, '..');

/** The part of the matrix one file runs: which screen widths and which colour schemes the matrix cases cover. */
export interface StepFrameMatrix {
  readonly widths: readonly number[];
  readonly schemes: readonly ('light' | 'dark')[];
}

export function registerStepFrameCentred(matrix: StepFrameMatrix): void {
  setDefaultTimeout(120_000);
  const widthsOf = <T extends number>(list: readonly T[]): T[] => list.filter(width => matrix.widths.includes(width));
  const schemesOf = (): ('light' | 'dark')[] =>
    ['light', 'dark'].filter(s => matrix.schemes.includes(s as 'light')) as ('light' | 'dark')[];
  const pairsOf = <T extends readonly [number, 'light' | 'dark']>(list: readonly T[]): T[] =>
    list.filter(([width, mode]) => matrix.widths.includes(width) && matrix.schemes.includes(mode));
  const shotsDir = process.env.FY_STEP_FRAME_SHOTS_DIR ?? '';
  const reportFile = process.env.FY_STEP_FRAME_REPORT ?? '';

  let browser: Browser;
  let directory = '';
  let server: ReturnType<typeof Bun.serve> | undefined;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'ferretry-step-centred-'));
    const child = Bun.spawn(
      [
        process.execPath,
        sceneBuilder,
        '--out',
        directory,
        '--entry',
        resolve(packageRoot, 'fixtures/step-frame-scene.tsx'),
      ],
      { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
    );
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (code !== 0) throw new Error(`the step frame scene did not build (${code}):\n${stderr}\n${stdout}`);
    const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
    const css = await readFile(manifest.css, 'utf8');
    const js = await readFile(manifest.js, 'utf8');
    const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
    server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: request =>
        new URL(request.url).pathname === '/app.js'
          ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
          : new Response(page, { headers: { 'content-type': 'text/html' } }),
    });
    browser = await sharedChromium();
    if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
  }, 180_000);

  afterAll(async () => {
    server?.stop(true);
    if (directory !== '') await rm(directory, { force: true, recursive: true });
  });

  interface Look {
    readonly width: number;
    readonly height: number;
    readonly scheme: 'light' | 'dark';
  }
  const phone = (look: Look): boolean => look.width < 600;

  const session = async (look: Look, fakeKeyboard = false): Promise<{ context: BrowserContext; tab: Page }> => {
    const context = await browser.newContext({
      viewport: { width: look.width, height: look.height },
      deviceScaleFactor: phone(look) ? 2 : 1,
      hasTouch: phone(look),
      isMobile: phone(look),
      colorScheme: look.scheme,
    });
    const origin = server?.url.origin ?? '';
    await context.route('**/*', async route =>
      new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
    );
    const tab = await context.newPage();
    tab.setDefaultTimeout(8_000);
    if (fakeKeyboard) await tab.addInitScript(FAKE_VISUAL_VIEWPORT);
    return { context, tab };
  };

  const load = async (tab: Page, query: string): Promise<void> => {
    await tab.goto(`${server?.url.origin ?? ''}/?${query}`);
    await tab.waitForSelector('[data-step-page]');
    // The first paint settles (fonts, the choice cards' own layout) before anything is measured.
    await tab.waitForTimeout(150);
  };

  const near = (actual: number, expected: number, tolerance: number, what: string): void => {
    expect(Math.abs(actual - expected), `${what}: ${actual} vs ${expected}`).toBeLessThanOrEqual(tolerance);
  };

  const WIDTHS = [390, 768, 1_440, 1_860] as const;
  const SCENES = [
    { scene: 'short', column: 600, label: 'a list page' },
    { scene: 'narrow', column: 440, label: 'a single-question page' },
  ] as const;

  /** The footer's painted ground: transparent while the page fits (the page's own background shows), opaque once it is pinned. */
  async function footerGround(tab: Page): Promise<string> {
    return tab.evaluate(
      () => getComputedStyle(document.querySelector('[data-step-footer]') as HTMLElement).backgroundColor,
    );
  }
  const TRANSPARENT = 'rgba(0, 0, 0, 0)';

  describe('O1: the block is centred both ways, the actions are attached, the step bar is over the column', () => {
    for (const width of widthsOf(WIDTHS))
      for (const scheme of schemesOf())
        for (const { scene, column, label } of SCENES)
          it(`${width}-${scheme}: ${label}`, async () => {
            const look: Look = { width, height: width < 600 ? 800 : 900, scheme };
            const { context, tab } = await session(look);
            try {
              await load(tab, `scene=${scene}&theme=studio-${scheme}`);
              const centre = await blockCentred(tab);
              expect(centre.overflows, 'the page fits').toBe(false);
              near(centre.share, 0.4, 0.02, `${width}-${scheme} ${scene}: above / (above + below)`);
              near(centre.offset, 0, 2, 'horizontal offset');
              const attached = await actionsAttached(tab);
              near(attached.gap, 32, 2, 'content to actions');
              expect(attached.stuck, 'nothing is stuck on a page that fits').toBeNull();
              expect(await footerGround(tab), 'no solid box behind the actions on a page that fits').toBe(TRANSPARENT);
              const bar = await stepBarOverColumn(tab);
              near(bar.bar.left, bar.column.left, 2, 'step bar left edge over the column');
              near(bar.bar.right, bar.column.right, 2, 'step bar right edge over the column');
              // The column is the design's width (600 / 440), or the screen less its two 16px gutters.
              near(bar.column.right - bar.column.left, Math.min(column, width - 32), 1, 'column width');
              // Next's right edge is the column's right edge.
              const next = await tab.locator('[data-step-next]').boundingBox();
              near((next?.x ?? 0) + (next?.width ?? 0), bar.column.right, 1, 'Next ends at the column');
              if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${width}-${scheme}-${scene}.png`) });
            } finally {
              await context.close();
            }
          });
  });

  describe('O1: a page taller than the screen scrolls from the top with its actions stuck in view', () => {
    for (const [width, height] of [
      [390, 700],
      [1_440, 600],
    ] as const)
      it(`${width}x${height}: spacers are 24px, the actions are stuck with the hairline`, async () => {
        const { context, tab } = await session({ width, height, scheme: 'light' });
        try {
          await load(tab, 'scene=pinned&theme=studio-light');
          const centre = await blockCentred(tab);
          expect(centre.overflows, 'the page overflows').toBe(true);
          near(centre.above, 24, 1, 'the room above the block');
          await tab.waitForFunction(
            () => document.querySelector('[data-step-footer]')?.getAttribute('data-stuck') === 'true',
          );
          const stuck = await actionsAttached(tab);
          expect(stuck.inViewport, 'the actions are on screen').toBe(true);
          expect(await footerGround(tab), 'pinned over more page: an opaque ground').not.toBe(TRANSPARENT);
          // Scrolled to the very end the actions are back in their own slot: not stuck, 32px under the content.
          await tab.evaluate(() => {
            const scroller = document.querySelector('[data-scroller]') as HTMLElement;
            scroller.scrollTop = scroller.scrollHeight;
          });
          await tab.waitForFunction(
            () => document.querySelector('[data-step-footer]')?.getAttribute('data-stuck') === null,
          );
          near((await actionsAttached(tab)).gap, 32, 2, 'at the end of the page');
          expect(await footerGround(tab), 'back in its own slot: transparent again').toBe(TRANSPARENT);
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${width}-long.png`) });
        } finally {
          await context.close();
        }
      });
  });

  describe('O1: the phone keyboard top-aligns the frame and rests the actions on it', () => {
    it('390 x 844, the visual viewport at 508px', async () => {
      const { context, tab } = await session({ width: 390, height: 844, scheme: 'light' }, true);
      try {
        await load(tab, 'scene=narrow&theme=studio-light');
        near((await blockCentred(tab)).share, 0.4, 0.02, 'centred before the keyboard');
        const read = await keyboardTopAligned(tab, '[data-field]', 508);
        expect(read.kb).toBe('open');
        expect(read.vvh).toBe('508px');
        near(read.frameHeight, 508, 1, 'the frame is exactly what is visible');
        expect(read.above, 'top-aligned: the spacer above is <= 16px').toBeLessThanOrEqual(16.5);
        expect(read.field.top, 'the field is on screen').toBeGreaterThanOrEqual(0);
        expect(read.field.bottom, 'the field is above the keyboard').toBeLessThanOrEqual(508);
        expect(read.actionsBottom, 'the actions are above the keyboard').toBeLessThanOrEqual(508.5);
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, '390-keyboard.png') });
        // The keyboard closes: the field loses focus and the viewport is whole again; centring comes back.
        await tab.evaluate(() => {
          (document.activeElement as HTMLElement).blur();
          (window as unknown as { __setVisible: (n: number) => void }).__setVisible(844);
        });
        await tab.waitForFunction(() => document.querySelector('[data-step-page]')?.getAttribute('data-kb') === null);
        near((await blockCentred(tab)).share, 0.4, 0.02, 'centred again');
      } finally {
        await context.close();
      }
    });
  });

  describe('O1: the heading stays where it is once the person acts', () => {
    const grow = async (tab: Page): Promise<number> => {
      const top = (): Promise<number> =>
        tab.evaluate(() => (document.querySelector('.fy-spf__title') as HTMLElement).getBoundingClientRect().top);
      const before = await top();
      await tab.evaluate(() => {
        const extra = document.createElement('div');
        extra.style.height = '120px';
        document.querySelector('.fy-spf__body')?.append(extra);
      });
      await tab.waitForTimeout(200);
      return (await top()) - before;
    };
    it('a page that grows after a press does not slide its heading', async () => {
      const { context, tab } = await session({ width: 1_440, height: 900, scheme: 'light' });
      try {
        await load(tab, 'scene=narrow&theme=studio-light');
        // A press holds the top only once the page has settled (400 ms of the same height).
        await tab.waitForTimeout(500);
        await tab.locator('[data-field]').click();
        near(await grow(tab), 0, 0.5, 'heading moved');
      } finally {
        await context.close();
      }
    });
    it('before any press the block follows its content (a page still loading is centred)', async () => {
      const { context, tab } = await session({ width: 1_440, height: 900, scheme: 'light' });
      try {
        await load(tab, 'scene=narrow&theme=studio-light');
        near(await grow(tab), -48, 1.5, 'heading moved up by 2/5 of the growth');
      } finally {
        await context.close();
      }
    });
  });

  interface Row {
    readonly style: string;
    readonly palette: string;
    readonly mode: string;
    readonly width: number;
    readonly scene: string;
    readonly fails: readonly string[];
    readonly warns: readonly string[];
  }
  const rows: Row[] = [];

  /** One combination through every hard and soft check. */
  const measureLook = async (
    tab: Page,
    style: string,
    palette: string,
    mode: 'light' | 'dark',
    width: number,
    scene: string,
    loud: boolean,
  ): Promise<Row> => {
    await load(tab, `scene=${scene}&style=${style}&palette=${palette}&mode=${mode}`);
    const fails: string[] = [];
    const warns: string[] = [];
    const centre = await blockCentred(tab);
    if (!centre.overflows) {
      if (Math.abs(centre.share - 0.4) > 0.02) fails.push(`centred ${centre.share.toFixed(3)}`);
      if (Math.abs(centre.offset) > 2) fails.push(`offset ${centre.offset.toFixed(1)}`);
      const attached = await actionsAttached(tab);
      if (Math.abs(attached.gap - 32) > 2) fails.push(`actions gap ${attached.gap.toFixed(1)}`);
    }
    const overflow = await tab.evaluate(() => {
      const scroller = document.querySelector('[data-scroller]') as HTMLElement;
      return Math.max(
        document.documentElement.scrollWidth - document.documentElement.clientWidth,
        scroller.scrollWidth - scroller.clientWidth,
      );
    });
    if (overflow > 0) fails.push(`sideways overflow ${overflow}px`);
    const text = await textContrast(tab, { within: '[data-step-page]', floor: 4.5 });
    if (text.checked < 4) fails.push(`contrast measured only ${text.checked} text runs`);
    for (const line of text.failures) (loud ? warns : fails).push(`contrast ${line}`);
    const walk = await walkFocusRings(tab);
    for (const stop of walk.stops) if (!stop.painted) fails.push(`no focus ring on ${stop.label}`);
    for (const line of walk.violations) fails.push(`focus ring clipped: ${line}`);
    if (walk.stops.length < 2) fails.push(`the keyboard reached ${walk.stops.length} controls`);
    return { style, palette, mode, width, scene, fails, warns };
  };

  /** The O3 bar scenes: what each page of the 7-page run must read and draw. */
  const BAR_SCENES = [
    { scene: 'bar-first', words: 'Step 1 of 7 · Connect — next: AI tools', back: false, quiet: false },
    { scene: 'bar-middle', words: 'Step 4 of 7 · Passkey — next: Look', back: true, quiet: true },
    { scene: 'bar-last', words: 'Step 7 of 7 · Your setup', back: true, quiet: false },
  ] as const;

  /** What the step bar must hold on one look: the O3 rules as measurements. Failing lines are returned. */
  const barFails = async (tab: Page, expected: (typeof BAR_SCENES)[number]): Promise<string[]> => {
    const read = await tab.evaluate(() => {
      const box = (el: Element | null) => {
        const r = el?.getBoundingClientRect();
        return r === undefined
          ? null
          : { left: r.left, right: r.right, top: r.top, bottom: r.bottom, w: r.width, h: r.height };
      };
      const bar = document.querySelector('[data-step-progress]');
      const back = [...document.querySelectorAll('[data-step-back]')];
      const later = [...document.querySelectorAll('[data-step-later]')];
      const field = document.querySelector('.fy-spf__body');
      const actions = document.querySelector('.fy-spf__actions');
      const text = bar?.querySelector('.fy-sp-progress__text');
      const segments = [...document.querySelectorAll('.fy-sp-progress__segment')].map(s => s.getBoundingClientRect());
      const primaries = [...document.querySelectorAll('[data-variant="primary"]')].filter(
        el => (el as HTMLElement).getBoundingClientRect().width > 0,
      );
      const before = (a: Element | null, b: Element | null): boolean =>
        a !== null && b !== null && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
      return {
        backCount: back.length,
        backBox: box(back[0] ?? null),
        backLabel: back[0]?.getAttribute('aria-label') ?? null,
        backInBar: back.every(el => bar?.contains(el) === true),
        backInActions: back.some(el => actions?.contains(el) === true),
        laterCount: later.length,
        laterBox: box(later[0] ?? null),
        laterText: later[0]?.textContent?.trim() ?? null,
        laterInBar: later.every(el => bar?.contains(el) === true),
        laterInActions: later.some(el => actions?.contains(el) === true),
        primaries: primaries.length,
        primariesInActions: primaries.filter(el => actions?.contains(el) === true).length,
        words: text?.textContent?.trim() ?? null,
        textBox: box(text ?? null),
        column: box(field),
        segLeft: Math.min(...segments.map(s => s.left)),
        segRight: Math.max(...segments.map(s => s.right)),
        order:
          before(bar, field) &&
          before(field, actions) &&
          before(later[0] ?? null, field) &&
          (back[0] === undefined || before(back[0], later[0] ?? null)),
      };
    });
    const fails: string[] = [];
    if (read.backCount !== (expected.back ? 1 : 0)) fails.push(`Back count ${read.backCount}`);
    if (expected.back) {
      if (read.backBox === null || Math.abs(read.backBox.w - 44) > 0.5 || Math.abs(read.backBox.h - 44) > 0.5)
        fails.push(`Back is ${read.backBox?.w}x${read.backBox?.h}, not 44x44`);
      if (read.backLabel !== 'Back') fails.push(`Back is named "${read.backLabel}"`);
      if (read.column !== null && read.backBox !== null && Math.abs(read.backBox.left - read.column.left) > 2)
        fails.push("Back is not on the column's start edge");
    }
    if (!read.backInBar || read.backInActions) fails.push('Back is outside the bar or inside the action row');
    if (read.laterCount !== 1) fails.push(`Finish later count ${read.laterCount}`);
    if (read.laterText !== 'Finish later') fails.push(`Finish later reads "${read.laterText}"`);
    if (!read.laterInBar || read.laterInActions) fails.push('Finish later is outside the bar or inside the action row');
    if (read.column !== null && read.laterBox !== null && Math.abs(read.laterBox.right - read.column.right) > 2)
      fails.push("Finish later is not on the column's end edge");
    if (read.primaries !== 1 || read.primariesInActions !== 1)
      fails.push(`primaries ${read.primaries} (${read.primariesInActions} in the row)`);
    if (read.words !== expected.words) fails.push(`words "${read.words}"`);
    if (read.column !== null) {
      if (Math.abs(read.segLeft - read.column.left) > 2 || Math.abs(read.segRight - read.column.right) > 2)
        fails.push('segments are not over the column');
    }
    if (!read.order) fails.push('keyboard order is not bar -> content -> actions');
    if (read.textBox !== null && read.laterBox !== null && read.textBox.right > read.laterBox.left + 0.5)
      fails.push('the words run under Finish later');
    if (read.textBox !== null && read.backBox !== null && read.textBox.left < read.backBox.right - 0.5)
      fails.push('the words run under Back');
    const quiet = await tab.locator('[data-step-quiet]').count();
    if (quiet !== (expected.quiet ? 1 : 0)) fails.push(`quiet count ${quiet}`);
    return fails;
  };

  describe('O3: the step bar on the first, a middle and the last page, in every style', () => {
    for (const width of widthsOf(WIDTHS))
      for (const mode of schemesOf())
        for (const expected of BAR_SCENES)
          it(`${width}-${mode}: ${expected.scene} in ${STYLES.length} styles`, async () => {
            const { context, tab } = await session({ width, height: width < 600 ? 800 : 900, scheme: mode });
            const failed: string[] = [];
            try {
              for (const entry of STYLES) {
                const row = await measureLook(
                  tab,
                  entry.id,
                  entry.defaultPalette,
                  mode,
                  width,
                  expected.scene,
                  entry.loud === true,
                );
                const bar = await barFails(tab, expected);
                const merged: Row = { ...row, fails: [...row.fails, ...bar] };
                rows.push(merged);
                if (merged.fails.length > 0) failed.push(`${entry.id}: ${merged.fails.join('; ')}`);
                if (
                  shotsDir !== '' &&
                  ((width === 390 && mode === 'dark') || (width === 1_440 && mode === 'light') || entry.id === 'studio')
                )
                  await tab.screenshot({
                    path: join(shotsDir, `bar-${expected.scene}-${entry.id}-${width}-${mode}.png`),
                  });
              }
            } finally {
              await context.close();
            }
            expect(failed.join('\n'), 'looks that failed a hard check').toBe('');
          });
    for (const [width, mode] of pairsOf([
      [390, 'dark'],
      [1_440, 'light'],
    ] as const))
      it(`${width}-${mode}: every palette on the Studio style, on the middle page`, async () => {
        const { context, tab } = await session({ width, height: width < 600 ? 800 : 900, scheme: mode });
        const failed: string[] = [];
        try {
          for (const palette of PALETTES) {
            const row = await measureLook(tab, 'studio', palette.id, mode, width, 'bar-middle', false);
            const bar = await barFails(tab, BAR_SCENES[1]);
            const merged: Row = { ...row, fails: [...row.fails, ...bar] };
            rows.push(merged);
            if (merged.fails.length > 0) failed.push(`${palette.id}: ${merged.fails.join('; ')}`);
          }
        } finally {
          await context.close();
        }
        expect(failed.join('\n'), 'palettes that failed a hard check').toBe('');
      });
  });

  describe('O1 owner add (&F8214): every style x its default palette x light + dark', () => {
    for (const width of widthsOf([390, 1_440] as const))
      for (const mode of schemesOf())
        it(`${width}-${mode}: ${STYLES.length} styles through geometry, overflow, contrast and the focus ring`, async () => {
          const { context, tab } = await session({ width, height: width < 600 ? 800 : 900, scheme: mode });
          const failed: string[] = [];
          try {
            for (const entry of STYLES)
              for (const { scene } of SCENES) {
                const row = await measureLook(
                  tab,
                  entry.id,
                  entry.defaultPalette,
                  mode,
                  width,
                  scene,
                  entry.loud === true,
                );
                rows.push(row);
                if (row.fails.length > 0) failed.push(`${entry.id}/${scene}: ${row.fails.join('; ')}`);
                if (
                  scene === 'short' &&
                  shotsDir !== '' &&
                  ((width === 390 && mode === 'dark') || (width === 1_440 && mode === 'light'))
                )
                  await tab.screenshot({ path: join(shotsDir, `style-${entry.id}-${width}-${mode}.png`) });
              }
          } finally {
            await context.close();
          }
          expect(failed.join('\n'), 'styles that failed a hard check').toBe('');
        });
  });

  describe('O1 owner add (&F8214): every palette on one style', () => {
    for (const [width, mode] of pairsOf([
      [390, 'dark'],
      [1_440, 'light'],
    ] as const))
      it(`${width}-${mode}: ${PALETTES.length} palettes on the Studio style`, async () => {
        const { context, tab } = await session({ width, height: width < 600 ? 800 : 900, scheme: mode });
        const failed: string[] = [];
        try {
          for (const palette of PALETTES) {
            const row = await measureLook(tab, 'studio', palette.id, mode, width, 'narrow', false);
            rows.push(row);
            if (row.fails.length > 0) failed.push(`${palette.id}: ${row.fails.join('; ')}`);
          }
        } finally {
          await context.close();
        }
        expect(failed.join('\n'), 'palettes that failed a hard check').toBe('');
      });
  });

  /** What a ChoiceList must hold on one look (design s08 `rowHeights`, s03 row anatomy). Failing lines are returned. */
  const listFails = async (
    tab: Page,
    expected: { readonly grid: boolean; readonly rows: number },
  ): Promise<string[]> => {
    const read = await tab.evaluate(() => {
      const box = (el: Element) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, w: r.width, h: r.height };
      };
      const rows = [...document.querySelectorAll<HTMLElement>('.fy-cl__row')];
      const list = document.querySelector<HTMLElement>('.fy-cl');
      const lines = (el: Element | null): number =>
        el === null ? 0 : el.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(el).lineHeight);
      return {
        list: list === null ? null : box(list),
        rows: rows.map(row => {
          const r = box(row);
          const pills = [...row.querySelectorAll('.fy-cl__pill')].map(box);
          const tick = row.querySelector('.fy-cl__tick');
          return {
            ...r,
            pillCount: pills.length,
            valueLines: lines(row.querySelector('.fy-cl__value')),
            pillsOutside: pills.filter(p => p.right > r.right + 0.5 || p.left < r.left - 0.5).length,
            tick: tick === null ? null : box(tick),
            sideways: row.scrollWidth - row.clientWidth,
          };
        }),
        skeletons: [...document.querySelectorAll('.fy-cl__skeleton')].map(box),
      };
    });
    const fails: string[] = [];
    if (read.list === null) return ['no .fy-cl on the page'];
    if (read.rows.length !== expected.rows) fails.push(`${read.rows.length} rows, expected ${expected.rows}`);
    for (const [index, row] of read.rows.entries()) {
      // 88px is a title line + two value lines. A row that carries BOTH a status and a "Recommended" pill may wrap them under the
      // title on a phone (measured: 106.6px in the wider styles at 390), so it is allowed one more pill line (112px).
      const most = row.pillCount > 1 ? 112 : 88;
      if (!expected.grid && (row.h < 44 || row.h > most)) fails.push(`row ${index} is ${row.h.toFixed(1)}px tall`);
      if (expected.grid && row.h < 44) fails.push(`tile ${index} is ${row.h.toFixed(1)}px tall`);
      if (row.valueLines > 2.01) fails.push(`row ${index} value is ${row.valueLines.toFixed(1)} lines`);
      if (row.pillsOutside > 0) fails.push(`row ${index} has a pill outside the row`);
      if (row.sideways > 0) fails.push(`row ${index} scrolls sideways by ${row.sideways}px`);
      if (row.tick !== null && row.tick.left < row.left + row.w / 2)
        fails.push(`row ${index}'s tick is not on the right`);
      if (row.left < read.list.left - 0.5 || row.right > read.list.right + 0.5)
        fails.push(`row ${index} leaves the list`);
    }
    if (!expected.grid) {
      const [first] = read.rows;
      for (const row of read.rows)
        if (first !== undefined && (Math.abs(row.left - first.left) > 0.5 || Math.abs(row.w - first.w) > 0.5))
          fails.push('rows do not share one width');
    }
    return fails;
  };

  const LIST_SCENES = [
    { scene: 'list', rows: 6, grid: false },
    { scene: 'list-one', rows: 3, grid: false },
  ] as const;

  describe('O5a: the choice list in every style', () => {
    for (const width of widthsOf(WIDTHS))
      for (const mode of schemesOf())
        it(`${width}-${mode}: ${STYLES.length} styles through the row, overflow, contrast and focus-ring checks`, async () => {
          const { context, tab } = await session({ width, height: width < 600 ? 800 : 900, scheme: mode });
          const failed: string[] = [];
          try {
            for (const entry of STYLES)
              for (const expected of LIST_SCENES) {
                const row = await measureLook(
                  tab,
                  entry.id,
                  entry.defaultPalette,
                  mode,
                  width,
                  expected.scene,
                  entry.loud === true,
                );
                const own = await listFails(tab, expected);
                const merged: Row = { ...row, fails: [...row.fails, ...own] };
                rows.push(merged);
                if (merged.fails.length > 0) failed.push(`${entry.id}/${expected.scene}: ${merged.fails.join('; ')}`);
                if (shotsDir !== '' && ((width === 390 && mode === 'dark') || (width === 1_440 && mode === 'light')))
                  await tab.screenshot({
                    path: join(shotsDir, `list-${expected.scene}-${entry.id}-${width}-${mode}.png`),
                  });
              }
          } finally {
            await context.close();
          }
          expect(failed.join('\n'), 'looks that failed a hard check').toBe('');
        });

    for (const [width, mode] of pairsOf([
      [390, 'dark'],
      [390, 'light'],
      [1_440, 'light'],
      [1_440, 'dark'],
    ] as const))
      it(`${width}-${mode}: grid, loading, error and empty on Studio`, async () => {
        const { context, tab } = await session({ width, height: width < 600 ? 800 : 900, scheme: mode });
        const failed: string[] = [];
        try {
          const check = async (
            scene: string,
            expected: { grid: boolean; rows: number },
            extra: () => Promise<string[]>,
          ) => {
            const row = await measureLook(tab, 'studio', 'studio', mode, width, scene, false);
            const own = [...(expected.rows > 0 ? await listFails(tab, expected) : []), ...(await extra())];
            const merged: Row = { ...row, fails: [...row.fails, ...own] };
            rows.push(merged);
            if (merged.fails.length > 0) failed.push(`${scene}: ${merged.fails.join('; ')}`);
            if (shotsDir !== '')
              await tab.screenshot({ path: join(shotsDir, `list-${scene}-studio-${width}-${mode}.png`) });
          };
          await check('list-grid', { grid: true, rows: 8 }, async () => {
            const lefts = await tab.evaluate(() => [
              ...new Set(
                [...document.querySelectorAll('.fy-cl__item')].map(i => Math.round(i.getBoundingClientRect().left)),
              ),
            ]);
            // A 600px column is 2-up (>= 560px of the list), a 390px phone is one column.
            return lefts.length === (width >= 768 ? 2 : 1) ? [] : [`grid has ${lefts.length} columns`];
          });
          await check('list-loading', { grid: false, rows: 0 }, async () => {
            const read = await tab.evaluate(() => ({
              skeletons: [...document.querySelectorAll('.fy-cl__skeleton')].map(
                el => el.getBoundingClientRect().height,
              ),
              inputs: document.querySelectorAll('.fy-cl input').length,
              ticked: document.querySelectorAll('.fy-cl [data-selected="true"]').length,
            }));
            return [
              ...(read.skeletons.length === 3 && read.skeletons.every(h => h >= 56)
                ? []
                : [`skeletons ${read.skeletons.join('/')}`]),
              ...(read.inputs === 0 && read.ticked === 0 ? [] : ['loading drew inputs or ticks']),
            ];
          });
          await check('list-error', { grid: false, rows: 6 }, async () =>
            (await tab.locator('.fy-cl__error [role="alert"], .fy-cl [role="alert"]').count()) === 1
              ? []
              : ['no single alert line'],
          );
          await check('list-empty', { grid: false, rows: 6 }, async () =>
            (await tab.locator('[data-empty]').count()) === 1 ? [] : ['no empty note'],
          );
        } finally {
          await context.close();
        }
        expect(failed.join('\n'), 'states that failed a hard check').toBe('');
      });
  });

  afterAll(async () => {
    if (reportFile === '' || rows.length === 0) return;
    const table = [
      '| style | palette | mode | width | scene | result |',
      '| --- | --- | --- | --- | --- | --- |',
      ...rows.map(
        row =>
          `| ${row.style} | ${row.palette} | ${row.mode} | ${row.width} | ${row.scene} | ${
            row.fails.length > 0
              ? `FAIL: ${row.fails.join('; ')}`
              : row.warns.length > 0
                ? `warn (loud): ${row.warns.length} contrast`
                : 'pass'
          } |`,
      ),
    ];
    await writeFile(reportFile, `${table.join('\n')}\n`);
  });
}
