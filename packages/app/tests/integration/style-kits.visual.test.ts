/**
 * THE STYLE KITS, in the real engine, on the theme matrix's specimen page (`plugins/conversation/tests/integration/app/fixtures/
 * theme-matrix-scene.tsx`): fourteen kits plus Studio and Geist, one probe, one row of expected values per style
 * (`../support/style-kit-table.ts`), and the few checks that are not a row.
 *
 * The specimen loads ONCE per width and `look()` switches style, palette, scheme and texture on it. The default cells are one
 * phone-light and one desktop-dark (`cells()`); `FY_VISUAL_GRID=full` runs every width x scheme. Each kit must FILL every slot of
 * the component style contract with its own idiom:
 *
 *   contract   the computed style of the real components: background, grain, markdown, spinner, motion, hypermedia, no gradient
 *   paint      the corner of a real screenshot holds the pattern the kit declares (never a wash)
 *   motion     the spinner's LIVE animations at fixed times, with `animation-name: none` injected to prove each check can fail,
 *              and again under reduced motion
 *   swatches   a style's own preview keeps its own mark and its own controls on a page of any other style
 *   rings      the keyboard ring is inside its control, >= 3:1 on its fill, never cut by a clipping ancestor
 *
 * `FY_STYLE_KITS_REPORT=<file>` writes the measured numbers (JSON); `FY_STYLE_KITS_SHOTS=<dir>` writes the specimen shots.
 */
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Page } from 'playwright-core';
import { readCssWithImports, readThemeCss, themeStylesDir } from '../../src/testing/theme-css.ts';
import { Spinner } from '../../src/ui/spinner.tsx';
import { cells, ringOf, settled, sharedChromium, visualScene } from '../support/browser/index.ts';
import {
  addCss,
  type Cell,
  cellRows,
  controlLook,
  type Controls,
  type ControlSet,
  differing,
  emulateTransparency,
  type FilledRead,
  kitPage,
  look,
  type Look,
  type Mode,
  mountFixSwatch,
  mountPlain,
  mountSwatch,
  near,
  PALETTE,
  PLAIN_CARD,
  paintedCorner,
  paintedRing,
  px,
  readClippedRings,
  readContract,
  readControlSet,
  readFilled,
  readMark,
  refused,
  runChecks,
  SEGMENTED,
  CHOSEN_CARD,
  SPINNER,
  spinnerMarkup,
  WIDTHS,
} from '../support/style-kits.ts';
import {
  CONTRACT,
  expectPulse,
  KIT_STYLES,
  MOTION,
  PAINT,
  SIGNATURE,
  SWATCH_PAGES,
  SWATCH_STYLES,
} from '../support/style-kit-table.ts';

setDefaultTimeout(60_000);

const report: Record<string, unknown> = {};
const reportFile = process.env.FY_STYLE_KITS_REPORT ?? '';
const shotsDirectory = process.env.FY_STYLE_KITS_SHOTS ?? '';
afterAll(async () => {
  if (reportFile !== '') await writeFile(reportFile, `${JSON.stringify(report, null, 2)}\n`);
});

const scene = visualScene({
  entry: '../../../plugins/conversation/tests/integration/app/fixtures/theme-matrix-scene.tsx',
  from: import.meta.dir,
  shots: 'STYLE_KITS',
});
/** The two specimen pages, each loaded once and tall enough for the whole specimen. */
const desktop = scene.page(
  { width: WIDTHS.desktop, scheme: 'dark' },
  { context: { viewport: { width: WIDTHS.desktop, height: 2_400 } } },
);
const phone = scene.page(
  { width: WIDTHS.phone, scheme: 'light' },
  { context: { viewport: { width: WIDTHS.phone, height: 2_400 } } },
);
const isPhone = (cell: Cell): boolean => cell.width <= 600;
const pageOf = (cell: Cell): Promise<Page> => kitPage(isPhone(cell) ? phone : desktop);
const desktopPage = (): Promise<Page> => kitPage(desktop);

/** Both widths x both schemes (the contract of a kit is the same at either); the sample takes phone-light and desktop-dark. */
const BOTH_WIDTHS = cellRows([WIDTHS.phone, WIDTHS.desktop]);
/** Desktop in both schemes: what a kit's motion, paint and swatches have always been read at. */
const DESKTOP = cellRows([WIDTHS.desktop]);
const ctxOf = (cell: Cell): { mode: Mode; phone: boolean } => ({ mode: cell.scheme, phone: isPhone(cell) });

const TEXTURE = (style: string, mode: Mode): Look => ({ style, mode, texture: true });

/* ------------------------------------------------------------------------------------------------------------------------
   CONTRACT: every kit fills every slot of the component style contract with its own idiom
   ------------------------------------------------------------------------------------------------------------------------ */

describe('each kit fills every slot of the component style contract with its own idiom', () => {
  for (const style of KIT_STYLES)
    for (const cell of cells(BOTH_WIDTHS))
      it(`${style} at ${cell.width} in ${cell.scheme}`, async () => {
        const page = await pageOf(cell);
        // The texture is ON here: the style's pattern idiom is read on the layer that draws it (empty chrome, under the page).
        await look(page, TEXTURE(style, cell.scheme));
        const read = await readContract(page);
        report[`${style}:${cell.width}:${cell.scheme}`] = read;
        runChecks(read, CONTRACT[style], ctxOf(cell));
      });
});

/**
 * THE TEXTURE IS OFF BY DEFAULT (owner, 2026-12-20: "grid background kinda annoying"): with Settings > Appearance > Background texture
 * untouched, no kit draws a pattern: the body's first layer is `none` and the texture layer is not displayed. The grain stays.
 */
describe('the background texture is off by default', () => {
  for (const style of KIT_STYLES)
    it(`${style} paints no pattern until the texture is turned on`, async () => {
      const page = await desktopPage();
      await look(page, { style, mode: 'light' });
      const read = await readContract(page);
      expect(read.layers0, 'no pattern layer on the body').toBe('none');
      expect(read.patternDisplay, 'the texture layer is not drawn').toBe('none');
    });
});

/* ------------------------------------------------------------------------------------------------------------------------
   PAINT: the surface is really PAINTED, not only declared
   ------------------------------------------------------------------------------------------------------------------------ */

describe('the field pattern and the grain are painted', () => {
  for (const style of KIT_STYLES)
    for (const cell of cells(DESKTOP))
      it(`${style} in ${cell.scheme}`, async () => {
        const page = await desktopPage();
        await look(page, TEXTURE(style, cell.scheme));
        const painted = await paintedCorner(page, PAINT[style].size);
        report[`painted:${style}:${cell.scheme}`] = painted;
        runChecks(painted, PAINT[style].checks, ctxOf(cell));
      });
});

/* ------------------------------------------------------------------------------------------------------------------------
   MOTION: the spinners are really moving (live animations and phase, not declarations)
   ------------------------------------------------------------------------------------------------------------------------ */

describe('the spinners are really moving, and each check can fail', () => {
  for (const style of KIT_STYLES) {
    const row = MOTION[style];
    for (const cell of cells(DESKTOP)) {
      it(`${style} in ${cell.scheme}: ${row.why}`, async () => {
        const page = await desktopPage();
        await look(page, { style, mode: cell.scheme });
        const live = await readMark(page, SPINNER, row.times);
        report[`motion:${style}:${cell.scheme}`] = live;
        expect(live.display, 'the parts a kit draws').toEqual(row.display);
        row.check(live);
        row.geometry?.(live);
        const dead = await readMark(page, SPINNER, row.times, true);
        expect(dead.active, 'animation-name: none stops every animation').toEqual([]);
        expect(() => row.check(dead), 'the assert fails when the mark does not move').toThrow();
      });

      const pulse = row.pulse;
      if (pulse !== undefined)
        it(`${style} in ${cell.scheme}, reduced motion: ${pulse.why}`, async () => {
          const page = await desktopPage();
          await look(page, { style, mode: cell.scheme });
          await page.emulateMedia({ reducedMotion: 'reduce' });
          await settled(page);
          const live = await readMark(page, SPINNER, pulse.times);
          report[`motion:${style}-reduced:${cell.scheme}`] = live;
          expectPulse(live, pulse);
          const arc = (selector: string): Promise<string> =>
            page.evaluate(
              sel => getComputedStyle(document.querySelector(`${sel} .fy-spinner-arc`) as Element).strokeDasharray,
              selector,
            );
          if (pulse.fullRing === true)
            expect(await arc(SPINNER), 'a full ring (the segmenting is a moving figure; a pulse has none)').toBe(
              '100px, 0px',
            );
          if (pulse.bracket === true) {
            const bracket = await page.evaluate(selector => {
              const p = getComputedStyle(document.querySelector(`${selector} .fy-spinner__p1`) as Element);
              return {
                stroke: p.stroke,
                ring: getComputedStyle(document.querySelector(`${selector} .fy-spinner-ring`) as Element).display,
              };
            }, SPINNER);
            expect(bracket.ring, 'the hidden ring is not what pulses').toBe('none');
            expect(bracket.stroke, 'the bracket is drawn in ink').not.toBe('none');
          }
          const dead = await readMark(page, SPINNER, pulse.times, true);
          expect(() => expectPulse(dead, pulse), 'the assert fails when the mark does not pulse').toThrow();
        });
    }
  }
});

/* ------------------------------------------------------------------------------------------------------------------------
   SWATCHES: a style's own preview keeps its own mark and its own controls on a page of any style
   ------------------------------------------------------------------------------------------------------------------------ */

describe('a swatch draws its own style’s spinner, on a page of any style', () => {
  for (const pageStyle of SWATCH_PAGES)
    it(`on a ${pageStyle} page: every swatch style keeps its own mark`, async () => {
      const page = await desktopPage();
      await look(page, { style: pageStyle, mode: 'light' });
      const source = await spinnerMarkup(page);
      for (const swatch of SWATCH_STYLES) {
        const selector = await mountSwatch(page, { style: swatch, palette: 'studio', mode: 'light', html: source });
        const read = await readMark(page, `${selector} svg`, [0]);
        const got = read.active.map(animation => `${animation.target}:${animation.name}:${animation.duration}`).sort();
        const mark = await page.evaluate(sel => {
          const part = getComputedStyle(document.querySelector(`${sel} .fy-spinner__p1`) as Element) as unknown as {
            rx: string;
          };
          return {
            ring: getComputedStyle(document.querySelector(`${sel} .fy-spinner-ring`) as Element).display,
            arc: getComputedStyle(document.querySelector(`${sel} .fy-spinner-arc`) as Element).strokeDasharray,
            round: part.rx,
          };
        }, selector);
        report[`swatch:${pageStyle}:${swatch}`] = { ...mark, parts: read.display, animations: got };
        const want = SIGNATURE[swatch];
        if (want === undefined) throw new Error(`no signature for ${swatch}`);
        expect(mark.ring, `${swatch} swatch on a ${pageStyle} page: ring`).toBe(want.ring);
        expect(read.display, `${swatch} swatch on a ${pageStyle} page: parts`).toEqual([...want.parts]);
        expect(got, `${swatch} swatch on a ${pageStyle} page: live animations`).toEqual([...want.animations].sort());
        if (want.arc !== undefined)
          expect(mark.arc, `${swatch} swatch on a ${pageStyle} page: arc dash`).toBe(want.arc);
        // The part geometry of a glass swatch is glass's, and only a glass swatch's: a dot is round, a bracket is not.
        expect(
          mark.round === '2.1px',
          `${swatch} swatch on a ${pageStyle} page: only a glass swatch draws a round dot`,
        ).toBe(swatch === 'glass');
      }
    });

  it('Glass and Neumorphism page rules do not change a Studio swatch in a Glass or Neumorphism page: the arc keeps its own hand', async () => {
    for (const pageStyle of ['glass', 'neumorphism'] as const) {
      const page = await desktopPage();
      await look(page, { style: pageStyle, mode: 'dark' });
      const selector = await mountSwatch(page, {
        style: 'studio',
        palette: 'studio',
        mode: 'dark',
        html: await spinnerMarkup(page),
      });
      const arc = await page.evaluate(sel => {
        const style = getComputedStyle(document.querySelector(`${sel} .fy-spinner-arc`) as Element);
        return { stroke: style.strokeWidth, dash: style.strokeDasharray, cap: style.strokeLinecap };
      }, selector);
      expect(arc, `a Studio swatch on a ${pageStyle} page`).toEqual({
        stroke: '2px',
        dash: '32px, 100px',
        cap: 'round',
      });
    }
  });

  /**
   * Gen Z and Anti-Posh read the same claim whole: every swatch is read on its OWN page (the reference), then on a page of each of
   * the others, and the two must match (ring, parts, every animation, every part's geometry). The computed transform of a RUNNING
   * animation depends on when it is read, so every animation under the swatch is frozen at its start before the read: the names,
   * durations, delays and the geometry are still compared whole, and the phase no longer is.
   */
  it('every swatch style reads the same on a Studio, Neo, Gen Z and Anti-Posh page as on its own page', async () => {
    const FINGERPRINT = `((selector) => {
      const svg = document.querySelector(selector);
      for (const animation of svg.getAnimations({ subtree: true })) { animation.pause(); animation.currentTime = 0; }
      const props = (el) => { const c = getComputedStyle(el); return [c.display, c.animationName, c.animationDuration, c.animationDelay, c.animationTimingFunction, c.width, c.height, c.rx, c.transform, c.strokeWidth, c.strokeDasharray, c.scale, c.transformOrigin].join('/'); };
      return [props(svg), ...[...svg.querySelectorAll('*')].map((el) => (el.getAttribute('class') ?? '') + ':' + props(el))].join('|');
    })`;
    const SWATCHES = [
      'studio',
      'geist',
      'mission',
      'hud',
      'neo',
      'raw',
      'swiss',
      'exaggerated',
      'genz',
      'antiposh',
    ] as const;
    const fingerprints = async (pageStyle: string): Promise<Record<string, string>> => {
      const page = await desktopPage();
      await look(page, { style: pageStyle, mode: 'light' });
      const source = await spinnerMarkup(page);
      const out: Record<string, string> = {};
      for (const swatch of SWATCHES) {
        const selector = await mountSwatch(page, { style: swatch, palette: 'studio', mode: 'light', html: source });
        out[swatch] = (await page.evaluate(`${FINGERPRINT}(${JSON.stringify(`${selector} svg`)})`)) as string;
      }
      return out;
    };
    const own: Record<string, string> = {};
    for (const style of SWATCHES) own[style] = (await fingerprints(style))[style] as string;
    for (const pageStyle of ['studio', 'neo', 'genz', 'antiposh'] as const) {
      const mixed = await fingerprints(pageStyle);
      for (const swatch of SWATCHES)
        expect(mixed[swatch], `${swatch} swatch on a ${pageStyle} page`).toBe(own[swatch] as string);
    }
    // The two marks really are in the references (the comparison is not between two blanks).
    expect(own.genz).toContain('fy-genz-sparkle');
    expect(own.antiposh).toContain('fy-antiposh-flip');
    expect(own.studio).not.toContain('fy-genz-sparkle');
    expect(own.studio).not.toContain('fy-antiposh-flip');
  });
});

/**
 * EVERY CONTROL, mixed: a swatch of one style, put on a page of another, paints exactly as it does on a page of its own style. Five
 * control sets, each over the pages and swatches its kit review named (a Studio swatch on a kit's page must read as on a Studio page;
 * a kit's swatch must read as on its own page).
 */
const GENZ_CONTROLS: ControlSet = {
  name: 'genz',
  attr: 'data-probe',
  html: `
  <button class="kt-btn" data-probe="btn">Outline</button>
  <button class="kt-btn" data-variant="primary" data-probe="btn-primary">Primary</button>
  <button class="kt-btn" data-variant="danger" data-probe="btn-danger">Danger</button>
  <button class="kt-btn" data-variant="ghost" data-probe="btn-ghost">Ghost</button>
  <input class="kt-input" data-probe="input">
  <textarea class="kt-input" data-probe="textarea-input"></textarea>
  <div class="kt-composer" data-probe="composer">Composer</div>
  <div class="kt-popover" role="menu" data-probe="menu"><div class="kt-menu-item" role="menuitem" data-probe="menu-item">Item</div></div>
  <section class="kt-panel" data-probe="panel"><header class="kt-panel__header"><span class="kt-label" data-probe="panel-label">Head</span></header><div class="kt-row" data-probe="row">Row</div></section>
  <div class="kt-tabbar" data-probe="tabbar"><button class="kt-tab" aria-selected="true" data-probe="tab">Tab</button><button class="kt-tab" aria-pressed="true" data-probe="chip">Chip</button></div>
  <span class="kt-badge" data-probe="badge">Badge</span>
  <div class="fy-cc__card" data-probe="card"><span class="fy-cc__title" data-probe="card-title">Card</span><span class="fy-cc__line" data-probe="card-line">line</span></div>
  <div class="fy-cc__card" data-selected="true" data-probe="card-selected"><span class="fy-cc__check" data-probe="tick"></span><span class="fy-cc__line" data-probe="card-selected-line">line</span></div>
  <div data-neo-segmented data-probe="segmented"><label data-probe="seg-off"><input type="radio" name="seg"><span>One</span></label><label data-probe="seg-on"><input type="radio" name="seg" checked><span>Two</span></label></div>
  <button role="switch" aria-checked="true" data-probe="switch"><span data-neo-switch-track data-probe="switch-track"><span data-neo-switch-thumb data-probe="switch-thumb"></span></span></button>
  <div class="fy-sp-progress__bar"><span class="fy-sp-progress__segment" data-state="done" data-probe="seg-done"></span><span class="fy-sp-progress__segment" data-state="current" data-probe="seg-current"></span></div>
  <div data-option-bar-track data-probe="bar"></div>
  <nav class="fy-settings-nav"><a class="fy-tab fy-tab--active" aria-current="page" href="#x" data-probe="nav-active"><span class="fy-icon" data-probe="nav-icon"></span>Active</a><a class="fy-tab" href="#y" data-probe="nav">Other</a></nav>
  <a href="#z" data-probe="link">link</a>
  <div class="kt-details" data-probe="details">Details</div>
  <div class="kt-sheet" data-probe="sheet">Sheet</div>`,
  props: {
    background: ['backgroundColor'],
    image: ['backgroundImage'],
    shadow: ['boxShadow'],
    blur: ['backdropFilter'],
    radius: ['borderTopLeftRadius'],
    border: ['borderTopStyle', 'borderTopWidth', 'borderTopColor'],
    borderBottom: ['borderBottomStyle', 'borderBottomWidth'],
    weight: ['fontWeight'],
    family: ['fontFamily'],
    tracking: ['letterSpacing'],
    transform: ['textTransform'],
    padding: ['padding'],
    transition: ['transitionProperty'],
    rotate: ['rotate'],
    translate: ['translate'],
    outlineOffset: ['outlineOffset'],
    colour: ['color'],
    opacity: ['opacity'],
  },
};

const GLASS_CONTROLS: ControlSet = {
  name: 'glass',
  attr: 'data-probe',
  html: `
  <button class="kt-btn" data-probe="btn">Outline</button>
  <button class="kt-btn" data-variant="primary" data-probe="btn-primary">Primary</button>
  <button class="kt-btn" data-variant="danger" data-probe="btn-danger">Danger</button>
  <button class="kt-btn" data-variant="ghost" data-probe="btn-ghost">Ghost</button>
  <input class="kt-input" data-probe="input">
  <textarea class="kt-input" data-probe="textarea-input"></textarea>
  <div class="kt-composer" data-probe="composer">Composer</div>
  <div class="kt-popover" data-probe="menu">Menu</div>
  <section class="kt-panel" data-probe="panel"><header class="kt-panel__header">Head</header><div class="kt-row" data-probe="row">Row</div><div class="kt-row" data-active="true" data-probe="row-active">Active</div></section>
  <div class="kt-groupcard" data-probe="groupcard">Group</div>
  <div class="kt-tabbar" data-probe="tabbar"><button class="kt-tab" aria-selected="true" data-probe="tab">Tab</button><button class="kt-navpill" aria-selected="true" data-probe="navpill">Pill</button></div>
  <span class="kt-badge" data-probe="badge">Badge</span>
  <div class="fy-cc__card" data-probe="card">Card</div>
  <div class="fy-cc__card" data-selected="true" data-probe="card-selected">Card</div>
  <div class="kt-details" data-probe="details">Details</div>
  <div class="kt-sheet" data-probe="sheet">Sheet</div>`,
  props: {
    background: ['backgroundColor'],
    shadow: ['boxShadow'],
    blur: ['backdropFilter'],
    radius: ['borderTopLeftRadius'],
    border: ['borderTopStyle', 'borderTopWidth', 'borderTopColor'],
    groove: ['borderBottomStyle'],
    weight: ['fontWeight'],
    tracking: ['letterSpacing'],
    padding: ['padding'],
    transition: ['transitionProperty'],
    outlineOffset: ['outlineOffset'],
  },
};

const LUCID_CONTROLS: ControlSet = {
  name: 'lucid',
  attr: 'data-c',
  html: `<div data-ctl style="padding:16px;display:grid;gap:12px;width:420px">
  <button class="kt-btn" data-c="quiet" type="button">Quiet</button>
  <button class="kt-btn" data-c="primary" data-variant="primary" type="button">Primary</button>
  <button class="kt-btn" data-c="ghost" data-variant="ghost" type="button">Ghost</button>
  <span class="kt-badge" data-c="badge">Badge</span>
  <input class="kt-input" data-c="input" value="field" aria-label="field" />
  <div class="fy-cc"><div class="fy-cc__grid">
    <label class="fy-cc__card" data-c="card" data-selected="true"><span class="fy-cc__check" data-c="tick">v</span><span class="fy-cc__title" data-c="title">Title</span><span class="fy-cc__line" data-c="line">line</span></label>
    <label class="fy-cc__card" data-c="card-off"><span class="fy-cc__title">Other</span></label>
  </div></div>
  <div role="radiogroup" data-neo-segmented="" data-c="seg" aria-label="seg" class="relative flex gap-1 rounded-control bg-surface-2 p-1">
    <label data-c="seg-on" class="flex rounded-tab px-3 py-1 border border-transparent bg-accent-soft font-semibold text-accent"><input type="radio" class="sr-only" checked name="seg" />One</label>
    <label data-c="seg-off" class="flex rounded-tab px-3 py-1 border border-transparent text-muted"><input type="radio" class="sr-only" name="seg" />Two</label>
  </div>
  <div class="kt-panel" data-c="panel"><div class="kt-panel__header" data-c="header"><span class="kt-label" data-c="label">Head</span></div>
    <div class="kt-row" data-c="row1">first</div><div class="kt-row" data-c="row2">second</div></div>
  <ul class="md" style="margin:0"><li data-c="md-li">item</li></ul>
</div>`,
  props: Object.fromEntries(
    [
      'backgroundColor',
      'backgroundImage',
      'boxShadow',
      'textShadow',
      'borderTopWidth',
      'borderTopStyle',
      'borderTopColor',
      'borderLeftWidth',
      'borderTopLeftRadius',
      'fontFamily',
      'fontWeight',
      'textTransform',
      'letterSpacing',
      'color',
      'translate',
      'transform',
      'outlineStyle',
      'outlineOffset',
      'display',
      'paddingLeft',
    ].map(name => [name, [name]]),
  ),
  pseudo: [
    ['label-before', '[data-c="label"]', '::before', ['content', 'display', 'width', 'backgroundColor']],
    ['header-before', '[data-c="header"]', '::before', ['content', 'display', 'width', 'backgroundColor']],
  ],
};

const RETRO_CONTROLS: ControlSet = {
  name: 'retro',
  attr: 'data-probe-control',
  html: `
  <button class="kt-btn" data-probe-control="button" data-variant="primary" type="button">Send</button>
  <button class="kt-btn" data-probe-control="ghost" type="button">Cancel</button>
  <label class="fy-cc__card" data-probe-control="card" data-selected="true"><input type="radio" class="sr-only" name="s" checked><span class="fy-cc__line">Left</span></label>
  <label class="fy-cc__card" data-probe-control="card-idle"><input type="radio" class="sr-only" name="s"><span class="fy-cc__line">Right</span></label>
  <div class="kt-panel" data-probe-control="panel"><div class="kt-panel__header" data-probe-control="header">Title</div><div>Body</div></div>
  <input class="kt-input" data-probe-control="input" aria-label="Name" value="Name">
  <span class="kt-badge" data-probe-control="badge">ok</span>`,
  // `color` is left out: a preview inherits its ink from the page unless a rule sets it, which is the shell's, not a kit's.
  props: Object.fromEntries(
    [
      'backgroundColor',
      'backgroundImage',
      'borderTopColor',
      'borderTopStyle',
      'borderTopWidth',
      'borderTopLeftRadius',
      'boxShadow',
      'fontWeight',
      'textTransform',
      'transitionDuration',
      'transitionProperty',
      'translate',
    ].map(name => [name, [name]]),
  ),
};

const SWISS_CONTROLS: ControlSet = {
  name: 'swiss',
  attr: 'data-probe-control',
  html: `<div class="fy-cc__card" data-selected="true" data-probe-control="card"><span class="fy-cc__check" data-probe-control="check"></span></div><input class="kt-input" data-probe-control="input"><span class="kt-badge" data-probe-control="badge">x</span><div class="kt-bubble" data-probe-control="bubble">x</div><div data-neo-segmented data-probe-control="segmented"><label><input type="radio" checked>x</label></div>`,
  props: {
    backgroundColor: ['backgroundColor'],
    borderColor: ['borderTopColor'],
    borderRadius: ['borderTopLeftRadius'],
    borderWidth: ['borderTopWidth'],
    boxShadow: ['boxShadow'],
    outlineOffset: ['outlineOffset'],
  },
};

/** The controls of `set` inside a swatch of `swatch` (or bare, with no swatch), on a page of `page`, in `mode`. */
const controlsOn = async (
  set: ControlSet,
  on: { page: string; pagePalette?: string; mode: Mode; cell?: Cell },
  swatch?: { style: string; palette: string; css?: string },
): Promise<Controls> => {
  const page = on.cell === undefined ? await desktopPage() : await pageOf(on.cell);
  const key = `${on.page}|${on.pagePalette ?? ''}|${on.mode}`;
  if (controlLook.get(page) === key) {
    // The same page look as the last read: only the previous mount goes (a swatch is a node this file added).
    await page.evaluate(() => document.querySelector('#swatch-controls')?.remove());
  } else {
    await look(page, { style: on.page, palette: on.pagePalette, mode: on.mode });
    controlLook.set(page, key);
  }
  const scope =
    swatch === undefined
      ? await mountPlain(page, set.html, 'swatch-controls')
      : await mountSwatch(page, { ...swatch, mode: on.mode, html: set.html, id: 'swatch-controls' });
  // A node just mounted has no transition to wait for, but a finite entrance animation (a card's pop) is run to its end before it is read.
  await page.evaluate(() => {
    for (const animation of document.getAnimations()) {
      const end = animation.effect?.getComputedTiming().endTime;
      if (typeof end === 'number' && Number.isFinite(end)) animation.finish();
    }
  });
  return await readControlSet(page, scope, set);
};

describe('a swatch keeps its own control paint on a page of another style', () => {
  const HOLDER = 'background:var(--bg);color:var(--fg);font-family:var(--font-body)';

  for (const cell of cells(DESKTOP))
    it(`${cell.scheme}: Studio, Gen Z and Anti-Posh swatches each read the same on Studio, Gen Z and Anti-Posh pages as on their own`, async () => {
      const mode = cell.scheme;
      const read = (pageStyle: string, swatch: string): Promise<Controls> =>
        controlsOn(GENZ_CONTROLS, { page: pageStyle, mode }, { style: swatch, palette: 'studio', css: HOLDER });
      const own: Record<string, Controls> = {};
      for (const swatch of ['studio', 'genz', 'antiposh']) own[swatch] = await read(swatch, swatch);
      for (const pageStyle of ['studio', 'genz', 'antiposh'] as const)
        for (const swatch of ['studio', 'genz', 'antiposh'] as const) {
          if (pageStyle === swatch) continue;
          const got = await read(pageStyle, swatch);
          const drifted = differing(own[swatch] as Controls, got);
          report[`swatch-controls:${mode}:${swatch}-on-${pageStyle}`] = { drifted };
          expect(drifted, `a ${swatch} swatch on a ${pageStyle} page (${mode}) drifted`).toEqual([]);
        }
      // The controls are really styled by each kit (the comparison is not between three identical Studios).
      for (const probe of [
        'btn',
        'input',
        'card',
        'badge',
        'menu',
        'segmented',
        'tick',
        'switch-track',
        'nav-active',
      ]) {
        expect(JSON.stringify(own.genz?.[probe]), `genz ${probe} differs from Studio`).not.toBe(
          JSON.stringify(own.studio?.[probe]),
        );
        expect(JSON.stringify(own.antiposh?.[probe]), `antiposh ${probe} differs from Studio`).not.toBe(
          JSON.stringify(own.studio?.[probe]),
        );
      }
    });

  /**
   * THE PHONE TILT (PR 2279 review). The Gen Z badge tilts -3deg and sits straight at 390. That phone rule was written for the page
   * alone, so at 390 a Gen Z swatch read -3deg on a Studio page and straight on a Gen Z one. The Gen Z swatch's badge reads the same
   * on a page of every style (at 1280 the tilt is the style's own and must stay), and a Studio swatch never takes the tilt.
   */
  for (const cell of cells(BOTH_WIDTHS))
    it(`the Gen Z badge tilt at ${cell.width} follows the swatch, not the page (${cell.scheme})`, async () => {
      const want = isPhone(cell) ? 'none' : '-3deg';
      const tilts: Record<string, string> = {};
      for (const pageStyle of ['studio', 'genz', 'antiposh'] as const) {
        for (const swatch of ['genz', 'studio'] as const) {
          const read = await controlsOn(
            GENZ_CONTROLS,
            { page: pageStyle, mode: cell.scheme, cell },
            { style: swatch, palette: 'studio', css: HOLDER },
          );
          tilts[`${swatch} swatch on ${pageStyle}`] = read.badge?.rotate ?? '';
        }
      }
      report[`badge-tilt:${cell.width}:${cell.scheme}`] = tilts;
      for (const pageStyle of ['studio', 'genz', 'antiposh'])
        expect(
          tilts[`genz swatch on ${pageStyle}`],
          `a Gen Z swatch badge on a ${pageStyle} page at ${cell.width}`,
        ).toBe(want);
      for (const pageStyle of ['studio', 'genz', 'antiposh'])
        expect(tilts[`studio swatch on ${pageStyle}`], `a Studio swatch badge on a ${pageStyle} page`).toBe('none');
    });

  for (const cell of cells(DESKTOP))
    it(`${cell.scheme}: every control in a Studio swatch reads the same on a Glass and a Neumorphism page as on a Studio page`, async () => {
      const swatch = { style: 'studio', palette: 'studio' };
      const want = await controlsOn(GLASS_CONTROLS, { page: 'studio', mode: cell.scheme }, swatch);
      for (const pageStyle of ['glass', 'neumorphism'] as const) {
        const got = await controlsOn(GLASS_CONTROLS, { page: pageStyle, mode: cell.scheme }, swatch);
        const drifted = differing(want, got);
        report[`swatch-controls:${cell.scheme}:${pageStyle}`] = { controls: Object.keys(want).length, drifted };
        expect(drifted, `a Studio swatch on a ${pageStyle} page (${cell.scheme}) drifted`).toEqual([]);
      }
    });

  // The page's palette is the swatch's own default palette: the controls are read wherever the swatch sits.
  const lucidOn = (page: string, swatch: string, mode: Mode): Promise<Controls> =>
    controlsOn(
      LUCID_CONTROLS,
      { page, pagePalette: PALETTE[swatch], mode },
      { style: swatch, palette: PALETTE[swatch] as string, css: HOLDER },
    );
  for (const style of ['lucid', 'briefing'] as const)
    for (const cell of cells(DESKTOP)) {
      it(`on a ${style} page (${cell.scheme}): a Studio swatch's controls read exactly as on a Studio page`, async () => {
        const home = await lucidOn('studio', 'studio', cell.scheme);
        const mixed = await lucidOn(style, 'studio', cell.scheme);
        report[`swatch-controls:studio-on-${style}:${cell.scheme}`] = { diff: differing(home, mixed) };
        expect(differing(home, mixed), `a Studio swatch on a ${style} page`).toEqual([]);
      });

      it(`a ${style} swatch (${cell.scheme}) paints the same on a Studio page as on its own page, and is not Studio's look`, async () => {
        const own = await lucidOn(style, style, cell.scheme);
        const onStudio = await lucidOn('studio', style, cell.scheme);
        const plain = await lucidOn('studio', 'studio', cell.scheme);
        expect(differing(own, onStudio), `a ${style} swatch on a Studio page`).toEqual([]);
        // The swatch really draws the style: the controls Studio draws one way are drawn another.
        const all = ['quiet', 'primary', 'badge', 'input', 'card', 'seg-on', 'header', 'row2'];
        const unlike = all.filter(name =>
          Object.keys(own[name] ?? {}).some(prop => own[name]?.[prop] !== plain[name]?.[prop]),
        );
        expect(unlike, `controls a ${style} swatch draws differently from Studio`).toEqual(all);
      });
    }

  it('on a Lucid page, a Briefing swatch and a Lucid swatch each keep their own controls (a mixed pair both ways)', async () => {
    const briefOnBrief = await lucidOn('briefing', 'briefing', 'light');
    const briefOnLucid = await lucidOn('lucid', 'briefing', 'light');
    const lucidOnLucid = await lucidOn('lucid', 'lucid', 'light');
    const lucidOnBrief = await lucidOn('briefing', 'lucid', 'light');
    expect(differing(briefOnBrief, briefOnLucid)).toEqual([]);
    expect(differing(lucidOnLucid, lucidOnBrief)).toEqual([]);
  });

  /**
   * A swatch's CONTROLS are its own style's too: the same control set is mounted as a `[data-swatch][data-style=S]` preview on a
   * STUDIO page (the neutral baseline: nothing of Retro or Pixel is on the page) and on a RETRO and on a PIXEL page. Whatever
   * differs is a Retro or Pixel page rule reaching into another style's preview.
   */
  it('on a Retro and a Pixel page, the Studio, Mission, HUD and Geist swatches keep the controls they have on a Studio page', async () => {
    const swatches = ['studio', 'mission', 'hud', 'geist'] as const;
    const on = (page: string, swatch: string): Promise<Controls> =>
      controlsOn(RETRO_CONTROLS, { page, mode: 'light' }, { style: swatch, palette: PALETTE[swatch] as string });
    const leaks: string[] = [];
    const baseline: Record<string, Controls> = {};
    for (const swatch of swatches) baseline[swatch] = await on('studio', swatch);
    for (const pageStyle of ['retro', 'pixel'] as const)
      for (const swatch of swatches)
        for (const line of differing(baseline[swatch] as Controls, await on(pageStyle, swatch)))
          leaks.push(`${pageStyle} page, ${swatch} swatch, ${line}`);
    report['swatch-controls'] = leaks;
    expect(leaks).toEqual([]);
  });

  /**
   * The same boundary for CONTROLS (the PR 2270 review): a swatch draws ITS OWN style's controls, whatever the page is wearing.
   * The reference is each style's controls on a page of that style; every swatch of that style, on a page of any style, must read
   * back the same values. HUD is not in this list: its own page rules still reach a swatch of another style, which is the HUD
   * kit's to scope.
   */
  it('on a page of Studio, Swiss, Exaggerated or Mission, every swatch style keeps its own controls', async () => {
    const PAGES = ['studio', 'swiss', 'exaggerated', 'mission'] as const;
    const reference: Record<string, Controls> = {};
    for (const style of PAGES)
      reference[style] = await controlsOn(SWISS_CONTROLS, { page: style, pagePalette: 'studio', mode: 'light' });
    // The reference has to tell the styles apart, or the comparison below proves nothing.
    expect(reference.swiss?.check?.borderRadius).toBe('0px');
    expect(reference.studio?.check?.borderRadius).not.toBe('0px');
    expect(reference.exaggerated?.input?.backgroundColor).toBe('rgba(0, 0, 0, 0)');
    expect(reference.studio?.input?.backgroundColor).not.toBe('rgba(0, 0, 0, 0)');
    for (const pageStyle of PAGES)
      for (const swatch of PAGES) {
        const got = await controlsOn(
          SWISS_CONTROLS,
          { page: pageStyle, pagePalette: 'studio', mode: 'light' },
          { style: swatch, palette: 'studio' },
        );
        report[`controls:${pageStyle}:${swatch}`] = got;
        expect(got, `${swatch} swatch on a ${pageStyle} page`).toEqual(reference[swatch] as Controls);
      }
  });
});

/**
 * A Retro swatch's segmented arc answers to the ROOT: Settings > Appearance > Motion sets `data-motion="reduced"` on `<html>`,
 * never on a swatch, so a Retro swatch under app-level reduced motion draws the plain full ring (`100px, 0px`).
 */
describe('a Retro swatch under app-level reduced motion draws the plain full ring', () => {
  for (const pageStyle of ['studio', 'retro', 'pixel'] as const)
    it(`on a ${pageStyle} page`, async () => {
      const page = await desktopPage();
      await look(page, { style: pageStyle, mode: 'light' });
      await mountSwatch(page, { style: 'retro', palette: 'geist', mode: 'light', html: await spinnerMarkup(page) });
      const dash = (): Promise<string> =>
        page.evaluate(
          () => getComputedStyle(document.querySelector('[data-swatch] .fy-spinner-arc') as Element).strokeDasharray,
        );
      expect(await dash(), 'motion on: the segmented arc').toBe('5.83px, 2.5px, 5.83px, 2.5px, 5.83px, 100px');
      await page.evaluate(() => document.documentElement.setAttribute('data-motion', 'reduced'));
      await settled(page);
      expect(await dash(), 'app-level reduced motion: the full ring').toBe('100px, 0px');
    });
});

/* ------------------------------------------------------------------------------------------------------------------------
   FILLED CONTROLS: a ring inside a filled control keeps >= 3:1 on its fill, and the busy mark keeps the button's ink
   ------------------------------------------------------------------------------------------------------------------------ */

const EVERY_PALETTE = ['studio', 'geist', 'mission', 'neo', 'hacker', 'vintage', 'vaporwave', 'contrast'] as const;

interface FilledRule {
  readonly styles: readonly string[];
  readonly palettes: (style: string) => readonly string[];
  /** Whether the ring may overhang its control, and by how little the check forgives. */
  readonly inside?: number;
  /** The busy mark is one figure: its brightest bar (`max`) or every bar (`min`) must clear 3:1 on the fill. */
  readonly busy: 'max' | 'min';
}

const FILLED: readonly FilledRule[] = [
  { styles: ['genz', 'antiposh'], palettes: style => [PALETTE[style] as string, 'contrast'], inside: 0, busy: 'max' },
  { styles: ['lucid', 'briefing'], palettes: () => EVERY_PALETTE, inside: 0.001, busy: 'min' },
  { styles: ['neo'], palettes: style => [PALETTE[style] as string], busy: 'max' },
  { styles: ['raw'], palettes: style => [PALETTE[style] as string], busy: 'min' },
];

describe('a style that moves its focus ring inside a filled control keeps the ring and the busy mark visible', () => {
  for (const rule of FILLED)
    for (const style of rule.styles)
      for (const cell of cells(DESKTOP))
        it(`${style} in ${cell.scheme}: keyboard focus on Send and the selected Settings link is >= 3:1 on its fill; the busy mark keeps the button's ink`, async () => {
          const page = await desktopPage();
          const failures: string[] = [];
          for (const palette of rule.palettes(style)) {
            await look(page, { style, palette, mode: cell.scheme });
            const read = await readFilled(page, 'body');
            report[`filled:${style}:${palette}:${cell.scheme}`] = read;
            for (const [name, stop] of [
              ['Send', read.send],
              ['selected Settings link', read.nav],
            ] as const) {
              if (!stop.focusVisible) failures.push(`${palette} ${name}: no :focus-visible`);
              if (stop.ratio < 3) failures.push(`${palette} ${name}: ring ${stop.ratio.toFixed(2)}:1 on its fill`);
              if (rule.inside !== undefined && stop.offset + stop.width > rule.inside)
                failures.push(
                  `${palette} ${name}: ring offset ${stop.offset} is outside the box (width ${stop.width})`,
                );
            }
            const ratios = read.busy.marks.map(mark => mark.ratio);
            if (ratios.length === 0) failures.push(`${palette}: the busy mark draws no parts`);
            else if ((rule.busy === 'max' ? Math.max(...ratios) : Math.min(...ratios)) < 3)
              failures.push(`${palette} busy mark: ${ratios.map(r => r.toFixed(2)).join(', ')}:1 on the Send fill`);
          }
          expect(failures).toEqual([]);
        });
});

/** The filled-control rules stay on their own page: a Studio swatch on a kit's page paints as on a Studio page. */
const LEAK: readonly {
  readonly pages: readonly string[];
  readonly pagePalette: (page: string) => string;
  readonly swatchPalette: string;
}[] = [
  { pages: ['genz', 'antiposh'], pagePalette: page => PALETTE[page] ?? 'studio', swatchPalette: 'neo' },
  { pages: ['lucid', 'briefing'], pagePalette: () => 'studio', swatchPalette: 'studio' },
  { pages: ['neo', 'raw'], pagePalette: () => 'neo', swatchPalette: 'neo' },
];

describe('the filled-control rules do not leak into a swatch of another style', () => {
  for (const group of LEAK)
    for (const pageStyle of group.pages)
      for (const cell of cells(DESKTOP))
        it(`on a ${pageStyle} page (${cell.scheme}): a Studio swatch's Send, busy mark and selected link paint exactly as on a Studio page`, async () => {
          const page = await desktopPage();
          const reads: Record<string, FilledRead> = {};
          for (const where of ['studio', pageStyle] as const) {
            await look(page, { style: where, palette: group.pagePalette(where), mode: cell.scheme });
            await mountFixSwatch(page, group.swatchPalette, cell.scheme);
            reads[where] = await readFilled(page, '#swatch-fix');
          }
          report[`swatch-filled:${pageStyle}:${cell.scheme}`] = reads;
          const base = reads.studio as FilledRead;
          const mixed = reads[pageStyle] as FilledRead;
          for (const key of ['send', 'nav'] as const)
            for (const field of ['background', 'shadow', 'ringColour', 'offset', 'width'])
              expect(mixed[key][field], `${key}.${field} in a Studio swatch on a ${pageStyle} page`).toEqual(
                base[key][field],
              );
          expect(mixed.busy, 'the busy mark in a Studio swatch').toEqual(base.busy);
        });
});

describe('the filled Send keeps a keyboard ring you can see, inside the control, in Glass and Neumorphism', () => {
  const chatCss = readFileSync(resolve(import.meta.dir, '../../../plugins/conversation/app/chat/chat.css'), 'utf8');
  for (const style of ['glass', 'neumorphism'] as const)
    for (const cell of cells(DESKTOP))
      it(`${style} in ${cell.scheme}: Send's ring is >= 3:1 against its fill on Indigo and High contrast (it was accent on accent, 1.00:1)`, async () => {
        const page = await desktopPage();
        await look(page, { style, mode: cell.scheme });
        await addCss(page, chatCss);
        const reads: Record<string, unknown> = {};
        for (const palette of ['studio', 'contrast']) {
          const read = await page.evaluate(paletteId => {
            document.documentElement.setAttribute('data-palette', paletteId);
            document.querySelector('#send-clip')?.remove();
            const clip = document.createElement('div');
            clip.id = 'send-clip';
            clip.setAttribute('data-kit-test', '');
            clip.style.cssText = 'overflow:hidden;width:max-content;padding:8px';
            clip.innerHTML = '<button class="fy-composer-send">Send</button>';
            document.body.prepend(clip);
            const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
            if (probe === null) throw new Error('no canvas');
            const rgb = (color: string): number[] => {
              probe.clearRect(0, 0, 1, 1);
              probe.fillStyle = color;
              probe.fillRect(0, 0, 1, 1);
              return Array.from(probe.getImageData(0, 0, 1, 1).data);
            };
            const lum = (c: number[]): number =>
              c.slice(0, 3).reduce((sum, v, i) => {
                const u = v / 255;
                return (
                  sum + (u <= 0.04045 ? u / 12.92 : ((u + 0.055) / 1.055) ** 2.4) * ([0.2126, 0.7152, 0.0722][i] ?? 0)
                );
              }, 0);
            const send = clip.querySelector<HTMLElement>('.fy-composer-send') as HTMLElement;
            send.focus({ preventScroll: true });
            const css = getComputedStyle(send);
            const a = lum(rgb(css.outlineColor));
            const b = lum(rgb(css.backgroundColor));
            return {
              visible: send.matches(':focus-visible'),
              ring: css.outlineColor,
              fill: css.backgroundColor,
              ratio: Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100,
              width: Number.parseFloat(css.outlineWidth),
              offset: Number.parseFloat(css.outlineOffset),
            };
          }, palette);
          reads[palette] = read;
          expect(read.visible, `${style} ${cell.scheme} ${palette}: the ring is drawn`).toBe(true);
          expect(
            read.ratio,
            `${style} ${cell.scheme} ${palette}: ring ${read.ring} on fill ${read.fill}`,
          ).toBeGreaterThanOrEqual(3);
          // INSIDE the control: the ring never overhangs, so no clipping ancestor can cut it (the clip box above is tight).
          expect(read.offset + read.width, `${style} ${cell.scheme} ${palette}: ring overhang`).toBeLessThanOrEqual(0);
        }
        report[`send-ring:${style}:${cell.scheme}`] = reads;
      });
});

/* ------------------------------------------------------------------------------------------------------------------------
   RINGS: the keyboard ring is inside its control, clear of its rule, and never cut
   ------------------------------------------------------------------------------------------------------------------------ */

describe('no focus ring of a kit sticks out of its control (a tight clipping box cuts nothing)', () => {
  for (const style of ['genz', 'antiposh'] as const)
    for (const cell of cells(DESKTOP))
      it(`${style} in ${cell.scheme}`, async () => {
        const page = await desktopPage();
        await look(page, { style, mode: cell.scheme });
        const rows = await readClippedRings(page);
        report[`ring:${style}:${cell.scheme}`] = rows;
        for (const row of rows) {
          expect(row.visible, `${row.id}: keyboard focus draws :focus-visible`).toBe(true);
          expect(row.reach, `${row.id}: the ring reaches 0px beyond its control`).toBe(0);
          expect(row.clipped, `${row.id}: the ring is inside the clipping box`).toBe(false);
          // A card (the Appearance style cards included), a palette chip and a field: the ring reads >= 3:1 on the control it is drawn on.
          if (/^(card|style-card|chip|input|textarea)/u.test(row.id))
            expect(row.ratio, `${row.id}: the ring is >= 3:1 on its control`).toBeGreaterThanOrEqual(3);
        }
      });
});

/**
 * THE CHOSEN CONTROLS' RING IS PAINTED CLEAR OF THEIR RULE AND READS >= 3:1 (the PR 2279 review + the T13 recheck). The chosen
 * segment of the Appearance Colour mode control and the chosen style card are filled with the selection colour and ruled in ink: a
 * ring in the focus colour over that fill measured 1.00:1 (Neo dark) to 1.98:1 (High contrast light). Each is read the way a viewer
 * sees it: a real key press focuses it, a real screenshot row gives the pixel ON the ring, just inside it and just outside it, and
 * the ring must be 2px+, start 1px past the rule, and read >= 3:1 on BOTH sides.
 */
describe('the focused chosen segment and style card draw a ring clear of their rule that reads >= 3:1 on both sides', () => {
  for (const style of ['genz', 'antiposh'] as const)
    for (const cell of cells(BOTH_WIDTHS))
      for (const palette of [PALETTE[style] as string, 'neo', 'contrast'])
        it(`${style} ${cell.width} ${cell.scheme} on ${palette}`, async () => {
          const page = await pageOf(cell);
          await look(page, { style, palette, mode: cell.scheme });
          await addCss(page, 'body::after { display: none !important; }');
          const reads = {
            'chosen segment': await paintedRing(page, SEGMENTED),
            'chosen card': await paintedRing(page, CHOSEN_CARD),
            card: await paintedRing(page, PLAIN_CARD),
          };
          report[`painted-ring:${style}:${cell.width}:${cell.scheme}:${palette}`] = reads;
          for (const [name, read] of Object.entries(reads)) {
            const said = `${style} ${cell.width} ${cell.scheme} ${palette} ${name} (${JSON.stringify(read)})`;
            expect(read.visible, `${said}: the keyboard focus draws :focus-visible`).toBe(true);
            expect(read.width, `${said}: the ring is >= 2px`).toBeGreaterThanOrEqual(2);
            // Gen Z's ring is clear of every rule it sits in; Anti-Posh's chosen segment too. Its cards keep the ring on their dashed
            // ink rule (the page's own ring, read >= 3:1 on both sides below), so only the segment's clearance is pinned there.
            if (style === 'genz' || name === 'chosen segment')
              expect(read.gap, `${said}: the ring starts 1px past the rule, never on it`).toBeGreaterThanOrEqual(1);
            expect(read.inside, `${said}: the ring vs what is just inside it`).toBeGreaterThanOrEqual(3);
            expect(read.outside, `${said}: the ring vs what is just outside it`).toBeGreaterThanOrEqual(3);
          }
        });
});

describe('the Swiss and Exaggerated focus rings stay inside their control', () => {
  for (const style of ['swiss', 'exaggerated'] as const)
    for (const cell of cells(DESKTOP))
      it(`${style} in ${cell.scheme}`, async () => {
        const page = await desktopPage();
        await look(page, { style, mode: cell.scheme });
        const ring = await page.evaluate(() => {
          const input = document.querySelector('input.kt-input') as HTMLInputElement;
          input.focus({ focusVisible: true } as FocusOptions);
          const cs = getComputedStyle(input);
          const field = {
            width: Number.parseFloat(cs.outlineWidth),
            offset: Number.parseFloat(cs.outlineOffset),
            style: cs.outlineStyle,
          };
          // A choice card (the scene has none): the style draws its own ring on the card when the control inside takes focus.
          const card = document.createElement('div');
          card.setAttribute('data-kit-test', '');
          card.className = 'fy-cc__card';
          card.innerHTML = '<button type="button">Choose</button>';
          document.body.append(card);
          (card.querySelector('button') as HTMLElement).focus({ focusVisible: true } as FocusOptions);
          const tick = document.createElement('span');
          tick.className = 'fy-cc__check';
          card.append(tick);
          const tickRadius = getComputedStyle(tick).borderTopLeftRadius;
          const ccs = getComputedStyle(card);
          return {
            ...field,
            card: { style: ccs.outlineStyle, offset: Number.parseFloat(ccs.outlineOffset), tickRadius },
          };
        });
        report[`ring:${style}:${cell.scheme}`] = ring;
        expect(ring.style).toBe('solid');
        expect(ring.width).toBeGreaterThanOrEqual(2);
        expect(ring.offset).toBeLessThanOrEqual(-ring.width);
        expect(ring.card.offset, "a choice card's own ring is never outside it").toBeLessThanOrEqual(0);
        expect(ring.card.tickRadius, "the chosen card's tick is square, not a round badge").toBe('0px');
      });
});

/** A regression guard: HUD's field ring is drawn INSIDE the field (a positive offset is a ring a clipping ancestor can cut). */
describe('the HUD field keeps its focus ring inside itself', () => {
  for (const cell of cells(DESKTOP))
    it(`in ${cell.scheme}`, async () => {
      const page = await desktopPage();
      await look(page, { style: 'hud', mode: cell.scheme });
      const ring = await page.evaluate(() => {
        const input = document.querySelector('input.kt-input') as HTMLInputElement;
        input.focus({ focusVisible: true } as FocusOptions);
        const cs = getComputedStyle(input);
        return {
          width: Number.parseFloat(cs.outlineWidth),
          offset: Number.parseFloat(cs.outlineOffset),
          style: cs.outlineStyle,
        };
      });
      report[`hud-field-ring:${cell.scheme}`] = ring;
      expect(ring.style).toBe('solid');
      expect(ring.width).toBeGreaterThanOrEqual(2);
      expect(ring.offset).toBeLessThanOrEqual(-ring.width);
    });
});

/**
 * THE PIXEL CHOICE CARD'S KEYBOARD RING (r11 S13). It is drawn INSIDE the card's border (reach 0, nothing can clip it) over a
 * contrasting inset band, so on the selected (inverted) fill, where the ring colour alone gives 1.65:1 in High contrast dark, the ring
 * still stands off its neighbours by >= 3:1. The choice cards sit in a `padding: 0; overflow: auto` holder, the worst case an ancestor
 * can be.
 */
describe('the Pixel choice card keeps its keyboard ring whole and legible', () => {
  for (const palette of ['hacker', 'contrast'])
    for (const cell of cells(BOTH_WIDTHS))
      it(`${palette} in ${cell.scheme} at ${cell.width}: reach 0, no clipping ancestor, ring >= 3:1 against both neighbours`, async () => {
        const page = await pageOf(cell);
        await look(page, { style: 'pixel', palette, mode: cell.scheme });
        await page.evaluate(() => {
          const grid = document.querySelector('.fy-cc') as HTMLElement;
          const holder = document.createElement('div');
          holder.setAttribute('data-probe', 'cc-clip');
          holder.style.cssText = 'overflow: auto; padding: 0;';
          grid.replaceWith(holder);
          holder.append(grid);
        });
        const stop = await ringOf(page, '.fy-cc input:checked');
        expect(stop, 'Tab reaches the chosen card').not.toBeNull();
        const read = await page.evaluate(() => {
          const colour = (window as unknown as { __colour: import('../support/browser/index.ts').ColourTools })
            .__colour;
          const card = (document.activeElement as HTMLElement).closest('.fy-cc__card') as HTMLElement;
          const style = getComputedStyle(card);
          const ring = colour.rgba(style.outlineColor);
          const fill = colour.backdrop(card);
          const inset = style.boxShadow.split(/,(?![^()]*\))/u).find(part => part.includes('inset'));
          const paint = inset === undefined ? null : /(rgba?\([^)]*\))/u.exec(inset);
          const band = paint === null ? fill : colour.over(colour.rgba(paint[1] as string), [...fill, 1]);
          const edge = colour.over(colour.rgba(style.borderTopColor), [
            ...colour.backdrop(card.parentElement as HTMLElement),
            1,
          ]);
          // What sits just OUTSIDE the ring: the band's outer gap when the ring is set in from the border, else the border.
          const gap =
            -Number.parseFloat(style.outlineOffset) -
            Number.parseFloat(style.borderTopWidth) -
            Number.parseFloat(style.outlineWidth);
          const border = gap > 0 ? band : edge;
          const lit = (below: readonly number[]): number[] => colour.over(ring, [...below, 1]);
          return {
            offset: Number.parseFloat(style.outlineOffset),
            width: Number.parseFloat(style.outlineWidth),
            inside: colour.ratio(lit(band), band),
            outside: colour.ratio(lit(border), border),
            bandDrawn: inset !== undefined,
            gap,
          };
        });
        report[`pixel-card-ring:${palette}:${cell.scheme}:${cell.width}`] = { reach: stop?.reach, ...read };
        expect(stop?.violations, 'a clipping ancestor cuts the ring').toEqual([]);
        expect(stop?.reach, 'the ring reaches 0px outside the card').toBe(0);
        expect(read.inside, 'ring against the band just inside it').toBeGreaterThanOrEqual(3);
        expect(
          read.outside,
          'ring against what sits just outside it (the band gap, or the border)',
        ).toBeGreaterThanOrEqual(3);
        // Put the page's own grid back for whoever reads it next.
        await page.evaluate(() => {
          const holder = document.querySelector('[data-probe="cc-clip"]') as HTMLElement;
          holder.replaceWith(...Array.from(holder.childNodes));
        });
      });
});

/* ------------------------------------------------------------------------------------------------------------------------
   TRANSPARENCY: nothing is see-through when the OS asks for no transparency
   ------------------------------------------------------------------------------------------------------------------------ */

describe('with prefers-reduced-transparency every kit surface is opaque', () => {
  for (const style of ['genz', 'antiposh'] as const)
    for (const cell of cells(DESKTOP))
      it(`${style} in ${cell.scheme}`, async () => {
        const page = await desktopPage();
        await look(page, { style, mode: cell.scheme });
        await emulateTransparency(page, 'reduce');
        await settled(page);
        const read = await page.evaluate(() => {
          const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
          if (canvas === null) throw new Error('no canvas');
          const alphaOf = (colour: string): number => {
            canvas.clearRect(0, 0, 1, 1);
            canvas.fillStyle = colour;
            canvas.fillRect(0, 0, 1, 1);
            return canvas.getImageData(0, 0, 1, 1).data[3] ?? 0;
          };
          const root = getComputedStyle(document.documentElement);
          const surfaces: Record<string, number> = {};
          for (const [name, selector] of [
            ['panel', '.kt-panel'],
            ['panel header', '.kt-panel__header'],
            ['button', '.kt-btn:not([data-variant])'],
            ['primary', '.kt-btn[data-variant="primary"]'],
            ['field', 'input.kt-input'],
            ['textarea', '[data-probe="textarea"]'],
            ['menu', '[role="menu"]'],
            ['badge', '.kt-badge'],
            ['choice card', '.fy-cc__card'],
            ['quote', '.md blockquote'],
            ['code', '.md pre'],
            ['table head', '.md th'],
            ['link', '.md a'],
          ] as const) {
            const el = document.querySelector(selector);
            if (el !== null) surfaces[name] = alphaOf(getComputedStyle(el).backgroundColor);
          }
          const token = (name: string): number => {
            const el = document.createElement('i');
            document.body.append(el);
            el.style.backgroundColor = root.getPropertyValue(name);
            const a = alphaOf(getComputedStyle(el).backgroundColor);
            el.remove();
            return a;
          };
          return {
            emulated: matchMedia('(prefers-reduced-transparency: reduce)').matches,
            surfaces,
            tokens: { hover: token('--hover-fill'), select: token('--select-fill') },
          };
        });
        report[`reduced-transparency:${style}:${cell.scheme}`] = read;
        expect(read.emulated).toBe(true);
        for (const [name, alpha] of Object.entries(read.surfaces))
          expect([0, 255], `${style} ${cell.scheme}: ${name} alpha ${alpha}`).toContain(alpha);
        // The highlight and the smudge tokens (Anti-Posh's tints) are opaque too.
        if (style === 'antiposh') {
          expect(read.tokens.hover, 'the hover smudge').toBe(255);
          expect(read.tokens.select, 'the highlighter').toBe(255);
        }
      });

  for (const cell of cells(DESKTOP))
    it(`Glass ${cell.scheme}: input.kt-input paints alpha 255 with prefers-reduced-transparency: reduce (it read 158/255)`, async () => {
      const page = await desktopPage();
      await look(page, { style: 'glass', mode: cell.scheme });
      await emulateTransparency(page, 'reduce');
      const read = await page
        .locator('input.kt-input')
        .first()
        .evaluate(node => {
          const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
          if (canvas === null) throw new Error('no canvas');
          canvas.fillStyle = getComputedStyle(node).backgroundColor;
          canvas.fillRect(0, 0, 1, 1);
          return {
            emulated: matchMedia('(prefers-reduced-transparency: reduce)').matches,
            background: getComputedStyle(node).backgroundColor,
            alpha: canvas.getImageData(0, 0, 1, 1).data[3],
          };
        });
      report[`reduced-transparency-input:${cell.scheme}`] = read;
      expect(read.emulated).toBe(true);
      expect(read.alpha).toBe(255);
    });
});

/* ------------------------------------------------------------------------------------------------------------------------
   STUDIO AND GEIST (r11 T5): the base kit, and Geist's differences from it, on a static page of the real stylesheets
   ------------------------------------------------------------------------------------------------------------------------ */

describe('Studio and Geist fill every slot of the component style contract', () => {
  const srcDir = join(themeStylesDir, '..');
  const MARKUP = `
<div class="md" id="md">
  <h1>Title</h1><h2>Section</h2>
  <p>Some <a href="#x" id="link">link</a> text.</p>
  <ul><li id="li">item</li></ul>
  <blockquote id="quote"><p>quoted</p></blockquote>
  <pre id="code"><code>const x = 1;</code></pre>
  <div class="md-table-scroll"><table id="table"><thead><tr><th>h</th><th>h2</th></tr></thead>
  <tbody><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></tbody></table></div>
</div>
<div class="fy-cc__card" data-pulse="true" id="card">choice</div>
<section class="kt-panel" id="panel">panel</section>
<button class="kt-btn" id="button" type="button">button</button>
<input class="kt-input" id="field" aria-label="field" />
<textarea class="kt-input" id="area" aria-label="area" rows="2"></textarea>
`;
  const TOKENS = [
    '--bg-pattern-size',
    '--bg-pattern-alpha',
    '--grain-alpha',
    '--motion-pop',
    '--motion-fast',
    '--press-translate',
    '--select-pop',
    '--hm-shape',
    '--hm-radius',
    '--hm-stroke',
    '--hm-font',
    '--hm-node-fill-alpha',
    '--hm-edge',
    '--hm-header',
    '--spinner-ring',
    '--spinner-parts',
  ] as const;

  interface Kit {
    readonly token: Readonly<Record<string, string>>;
    readonly css: Readonly<Record<string, string>>;
    readonly parts: {
      readonly count: number;
      readonly display: readonly string[];
      readonly width: readonly number[];
      readonly height: readonly number[];
      readonly duration: readonly string[];
      readonly timing: readonly string[];
      readonly ring: string;
    };
    readonly focus: Readonly<
      Record<string, { readonly offset: string; readonly width: string; readonly style: string }>
    >;
  }

  let page: Page;
  const open = async (): Promise<Page> => {
    if (page !== undefined) return page;
    const browser = await sharedChromium();
    page = await (await browser.newContext()).newPage();
    const css = [
      readThemeCss(),
      readFileSync(join(srcDir, 'ui/design-system.css'), 'utf8'),
      readCssWithImports(join(srcDir, 'ui/spinner.css')),
      readCssWithImports(join(srcDir, 'compose/choice-cards.css')),
      readFileSync(join(srcDir, 'styles/index.css'), 'utf8').replace(/^@(import|tailwind)[^;]*;\s*$/gmu, ''),
    ].join('\n');
    await page.setContent(
      `<!doctype html><html><head><style>${css}</style></head><body>${MARKUP}${renderToStaticMarkup(createElement(Spinner, {}))}</body></html>`,
    );
    return page;
  };
  afterAll(async () => {
    await page?.context().close();
  });

  /** `texture` is Settings > Appearance > Background texture (`<html data-texture="on">`): off by default, and the only thing that draws a pattern. */
  const kit = async (style: 'studio' | 'geist', texture: 'on' | 'off' = 'off'): Promise<Kit> =>
    (await open()).evaluate(
      ([styleId, tokens, textureChoice]) => {
        const root = document.documentElement;
        root.setAttribute('data-style', styleId as string);
        root.setAttribute('data-palette', styleId as string);
        root.setAttribute('data-mode', 'light');
        if (textureChoice === 'on') root.setAttribute('data-texture', 'on');
        else root.removeAttribute('data-texture');
        const rootStyle = getComputedStyle(root);
        const token: Record<string, string> = {};
        for (const name of tokens as readonly string[]) token[name] = rootStyle.getPropertyValue(name).trim();
        const q = (selector: string): Element => document.querySelector(selector) as Element;
        const css: Record<string, string> = {};
        const read = (key: string, selector: string, props: readonly string[], pseudo?: string): void => {
          const computed = getComputedStyle(q(selector), pseudo);
          for (const prop of props) css[`${key}|${prop}`] = computed.getPropertyValue(prop);
        };
        read('body', 'body', ['background-image']);
        read('texture', 'html', ['background-image', 'display'], '::before');
        read('after', 'body', ['opacity', 'background-image'], '::after');
        read('h1', '.md h1', ['border-bottom-width', 'border-bottom-style', 'font-size', 'font-weight']);
        read('h2', '.md h2', ['border-bottom-width', 'font-size']);
        read('code', '#code', ['border-top-width', 'border-top-left-radius', 'border-left-width', 'box-shadow']);
        read('quote', '#quote', ['border-left-width', 'padding-left', 'font-style']);
        read('td', '.md td', ['border-left-width', 'border-bottom-width']);
        read('th', '.md th', ['border-left-width', 'text-transform']);
        read('link', '#link', ['font-weight', 'text-decoration-line']);
        read('card', '#card', ['animation-duration']);
        read('panel', '#panel', ['background-image', 'border-top-left-radius']);
        read('button', '#button', ['background-image', 'translate']);
        read('field', '#field', ['background-image']);
        read('area', '#area', ['border-top-left-radius', 'background-image']);
        read('table', '#table', ['border-top-left-radius']);
        const spinner = q('.fy-spinner');
        const parts = [...spinner.querySelectorAll('[class*="fy-spinner__p"]')];
        const partStyles = parts.map(part => getComputedStyle(part));
        const boxes = parts.map(part => part.getBoundingClientRect());
        const focus: Record<string, { offset: string; width: string; style: string }> = {};
        for (const id of ['button', 'field', 'area', 'link']) {
          const el = document.getElementById(id) as HTMLElement;
          el.focus();
          const computed = getComputedStyle(el);
          focus[id] = { offset: computed.outlineOffset, width: computed.outlineWidth, style: computed.outlineStyle };
          el.blur();
        }
        return {
          token,
          css,
          parts: {
            count: parts.length,
            display: partStyles.map(style => style.display),
            width: boxes.map(box => box.width),
            height: boxes.map(box => box.height),
            duration: partStyles.map(style => style.animationDuration),
            timing: partStyles.map(style => style.animationTimingFunction),
            ring: getComputedStyle(q('.fy-spinner-ring')).display,
          },
          focus,
        };
      },
      [style, TOKENS, texture] as const,
    );

  const seconds = (value: string): number =>
    value.endsWith('ms') ? Number.parseFloat(value) / 1000 : Number.parseFloat(value);
  const noGradient = (value: string): boolean => !/gradient/u.test(value);
  const tok = (read: Kit, name: string): string => read.token[name] ?? '';
  const sty = (read: Kit, key: string): string => read.css[key] ?? '';

  /** The four spokes: every one of them DOING something, in sequence a quarter-second apart. */
  const expectSpokesInSequence = (read: Awaited<ReturnType<typeof readMark>>): void => {
    const active = read.active.filter(animation => animation.target !== 'mark');
    expect(active.length, 'four spokes').toBe(4);
    expect(
      active.map(spoke => spoke.name),
      'each spoke runs the spoke keyframes',
    ).toEqual(Array.from({ length: 4 }, () => 'fy-spinner-part'));
    expect(
      active.map(spoke => spoke.state),
      'all four are running',
    ).toEqual(Array.from({ length: 4 }, () => 'running'));
    expect(new Set(active.map(spoke => spoke.duration))).toEqual(new Set([1000]));
    expect(active.every(spoke => spoke.iterations === 'Infinity')).toBe(true);
    // Clockwise N, E, S, W = p1, p2, p4, p3: phase offsets of 0, 250, 500, 750 ms.
    expect(
      ['p1', 'p2', 'p4', 'p3'].map(part => active.find(spoke => spoke.target === part)?.delay),
      'staggered a quarter turn apart',
    ).toEqual([0, 250, 500, 750]);
    const at = (part: string, index: number): number => (read.opacity[part] ?? [])[index] ?? Number.NaN;
    // t = 100 ms: only N has begun (1 - .75 * .1); the others still sit at their rest opacity .25.
    near(at('p1', 0), 0.925, 2);
    near(at('p2', 0), 0.25, 2);
    // t = 600 ms: N is fading (.55), E mid-way (.7375), S has just lit (.925), W has not begun (.25).
    near(at('p1', 2), 0.55, 2);
    near(at('p2', 2), 0.7375, 2);
    near(at('p4', 2), 0.925, 2);
    near(at('p3', 2), 0.25, 2);
  };
  const SAMPLE_TIMES = [100, 350, 600, 850] as const;

  it('Studio is the base: no pattern, no grain, its arc, the base motion, a shaped hypermedia', async () => {
    const studio = await kit('studio');
    expect(studio.css['body|background-image']).toMatch(/^none(, none)*$/u);
    expect(studio.css['after|opacity']).toBe('0');
    expect(
      (await kit('studio', 'on')).css['texture|background-image'],
      'Studio draws no pattern even with the texture on',
    ).toBe('none');
    expect(studio.parts.ring).not.toBe('none');
    expect(studio.parts.display.every(display => display === 'none')).toBe(true);
    expect(tok(studio, '--hm-shape')).toBe('shaped');
    expect(tok(studio, '--hm-edge')).toBe('curve');
    expect(tok(studio, '--hm-header')).toBe('band');
    expect(px(tok(studio, '--hm-radius'))).toBeGreaterThanOrEqual(8);
    expect(tok(studio, '--hm-stroke')).toBe('1px');
    expect(tok(studio, '--hm-font')).toContain('Inter');
    expect(px(tok(studio, '--hm-node-fill-alpha'))).toBeGreaterThan(0.5);
  });

  it('Geist draws a hairline grid, only when the background texture is on, and no grain', async () => {
    const off = await kit('geist');
    expect(off.css['body|background-image'], 'the body never paints the grid behind what is read').not.toContain(
      'conic-gradient',
    );
    expect(off.css['texture|display'], 'off by default: the texture layer is not drawn').toBe('none');
    const geist = await kit('geist', 'on');
    expect(geist.css['texture|display']).toBe('block');
    expect(geist.css['texture|background-image']).toContain('conic-gradient');
    expect(px(tok(geist, '--bg-pattern-size'))).toBeGreaterThanOrEqual(24);
    expect(geist.css['after|opacity']).toBe('0');
  });

  it("Geist's markdown is its own: rules under headings, a boxed code block, an indented quote, rule tables, weighted links", async () => {
    const studio = await kit('studio');
    const geist = await kit('geist');
    expect(px(sty(studio, 'h1|border-bottom-width'))).toBe(0);
    expect(px(sty(geist, 'h1|border-bottom-width'))).toBe(1);
    expect(px(sty(geist, 'h2|border-bottom-width'))).toBe(0);
    expect(px(sty(geist, 'h1|font-size'))).toBeLessThan(px(sty(studio, 'h1|font-size')));
    expect(px(sty(geist, 'code|border-top-left-radius'))).toBe(6);
    expect(px(sty(geist, 'code|border-left-width'))).toBe(1);
    expect(px(sty(geist, 'quote|border-left-width'))).toBe(0);
    expect(px(sty(geist, 'quote|padding-left'))).toBeGreaterThanOrEqual(12);
    expect(px(sty(studio, 'td|border-left-width'))).toBeGreaterThan(0);
    expect(px(sty(geist, 'td|border-left-width'))).toBe(0);
    expect(px(sty(geist, 'td|border-bottom-width'))).toBe(1);
    expect(px(sty(geist, 'link|font-weight'))).toBeGreaterThanOrEqual(500);
    expect(sty(geist, 'link|text-decoration-line')).toBe('underline');
  });

  it("Geist's spinner is four hairline spokes in sequence, not the arc and never dots", async () => {
    const geist = await kit('geist');
    expect(geist.parts.ring).toBe('none');
    expect(geist.parts.count).toBe(4);
    expect(geist.parts.display.every(display => display !== 'none')).toBe(true);
    for (const [index, width] of geist.parts.width.entries()) {
      const height = geist.parts.height[index] ?? 0;
      expect(Math.min(width, height), 'a hairline').toBeLessThanOrEqual(1.5);
      expect(Math.max(width, height), 'a spoke').toBeGreaterThanOrEqual(3.5);
    }
    expect(new Set(geist.parts.duration).size).toBe(1);
    expect(geist.parts.timing[0]).toBe('linear');
    expect(seconds(geist.parts.duration[0] ?? '')).toBeGreaterThanOrEqual(0.8);
  });

  it("Geist's four spokes are really animating, lit in sequence a quarter-second apart (live animations + opacity at fixed times)", async () => {
    await kit('geist');
    expectSpokesInSequence(await readMark(await open(), '.fy-spinner', SAMPLE_TIMES));
  });

  it('the spinner assert FAILS when Chromium has the spoke animations disabled (animation-name: none)', async () => {
    await kit('geist');
    const disabled = await readMark(await open(), '.fy-spinner', SAMPLE_TIMES, true);
    expect(disabled.active, 'animation-name: none stops every animation').toEqual([]);
    expect(() => expectSpokesInSequence(disabled)).toThrow();
    // and the same geometry/duration/easing read the older test makes still passes — only the live animations catch it
    expect((await kit('geist')).parts.count).toBe(4);
  });

  it('Geist is snappy: a shorter pop than Studio, no press shift', async () => {
    const studio = await kit('studio');
    const geist = await kit('geist');
    expect(seconds(tok(geist, '--motion-pop'))).toBeLessThan(seconds(tok(studio, '--motion-pop')));
    expect(seconds(sty(geist, 'card|animation-duration'))).toBeLessThan(
      seconds(sty(studio, 'card|animation-duration')),
    );
    expect(Number.parseFloat(tok(geist, '--select-pop'))).toBeLessThan(Number.parseFloat(tok(studio, '--select-pop')));
    expect(tok(geist, '--press-translate')).toBe('0px');
  });

  it("Geist's hypermedia is flat: outlined nodes, hairlines, straight edges, a label header", async () => {
    const geist = await kit('geist');
    expect(tok(geist, '--hm-shape')).toBe('flat');
    expect(tok(geist, '--hm-stroke')).toBe('1px');
    expect(tok(geist, '--hm-edge')).toBe('straight');
    expect(tok(geist, '--hm-header')).toBe('label');
    expect(Number.parseFloat(tok(geist, '--hm-node-fill-alpha'))).toBe(0);
    expect(px(tok(geist, '--hm-radius'))).toBeLessThanOrEqual(6);
    expect(tok(geist, '--hm-font')).toContain('Geist');
  });

  for (const style of ['studio', 'geist'] as const)
    it(`${style}: no gradient background, no radius over 16px on a multi-line field, code block or table, focus drawn inside`, async () => {
      const read = await kit(style);
      for (const key of [
        'panel|background-image',
        'button|background-image',
        'field|background-image',
        'area|background-image',
      ])
        expect(noGradient(sty(read, key)), `${style} ${key}`).toBe(true);
      for (const key of ['area|border-top-left-radius', 'code|border-top-left-radius', 'table|border-top-left-radius'])
        expect(px(sty(read, key)), `${style} ${key}`).toBeLessThanOrEqual(16);
      for (const [id, ring] of Object.entries(read.focus)) {
        expect(px(ring.offset), `${style} ${id} focus ring offset`).toBeLessThanOrEqual(0);
        expect(ring.style, `${style} ${id} draws a ring`).not.toBe('none');
        expect(px(ring.width), `${style} ${id} ring width`).toBeGreaterThanOrEqual(2);
      }
    });
});

/* ------------------------------------------------------------------------------------------------------------------------
   SHOTS (optional): `FY_STYLE_KITS_SHOTS=<dir>` writes the specimen of Studio and each kit, 1280 + 390, light + dark, and a close
   crop of each spinner at four fixed times: the shots a PR's verdict reads. Nothing is written otherwise.
   ------------------------------------------------------------------------------------------------------------------------ */

describe.skipIf(shotsDirectory === '')('the specimen shots', () => {
  for (const style of ['studio', ...KIT_STYLES] as const)
    for (const cell of BOTH_WIDTHS)
      it(`${style} ${cell.width} ${cell.scheme}`, async () => {
        await mkdir(shotsDirectory, { recursive: true });
        const page = await pageOf(cell);
        await look(page, { style, mode: cell.scheme });
        // The specimen paints its own opaque page cover over the body; a shot of the STYLE shows the field it lays down.
        await addCss(page, '[data-specimen] { background: transparent !important; }');
        await page.screenshot({
          fullPage: false,
          path: join(shotsDirectory, `${style}-${cell.width}-${cell.scheme}.png`),
        });
        if (isPhone(cell)) return;
        await page.evaluate(selector => {
          const svg = document.querySelector(selector) as SVGElement;
          svg.setAttribute('width', '96');
          svg.setAttribute('height', '96');
        }, SPINNER);
        for (const time of [50, 350, 650, 910]) {
          await page.evaluate(
            ([selector, at]) => {
              const svg = document.querySelector(selector as string) as SVGElement;
              for (const animation of document.getAnimations()) {
                const target = (animation.effect as KeyframeEffect).target as Element;
                if (animation instanceof CSSAnimation && (target === svg || svg.contains(target))) {
                  animation.pause();
                  animation.currentTime = at as number;
                }
              }
            },
            [SPINNER, time] as const,
          );
          await page
            .locator(SPINNER)
            .screenshot({ path: join(shotsDirectory, `spinner-${style}-${cell.scheme}-${time}.png`) });
        }
      });
});

/** Last: no page asked for anything outside itself (the grain is an inline data URI, so it needs no request). */
describe('the page asked for nothing outside itself', () => {
  it('refused no request', () => {
    expect(refused, 'the page asked for nothing outside itself').toEqual([]);
  });
});
