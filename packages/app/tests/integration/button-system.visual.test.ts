/**
 * ONBOARDING O2: THE BUTTON SYSTEM in a real browser (`fixtures/button-system-scene.tsx`), light and dark, 390 and 1440:
 * every variant x size x state, read as COMPUTED style off the real tokens (the design's §3.1-§3.4 rules, each a check).
 *   - a disabled button is a flat fill with muted ink, NEVER `opacity` (the global 55% fade is gone);
 *   - a busy button keeps its variant's colour, softened to 85%, and is not drawn as disabled;
 *   - `lg` is 48 px tall, 15 px / 600, no narrower than 120 px;
 *   - the destructive confirm is the one filled `--err`; destructive-quiet is `--err` ink on no fill;
 *   - the old names: `ghost` / `outline` render as the new ones; `danger` keeps its OLD look (the bare .kt-btn with an --err outline and
 *     --err ink, shadow included) until O9, and a raw non-.kt-btn disabled button keeps the old 55% fade;
 *   - `onePrimary` counts one in a step row, and a disabled primary's reason is visible and wired by aria-describedby.
 *
 * OWNER ADD (F8214: "good on desktop and mobile and fit all our themes"): the second block runs ALL 17 styles x their default
 * palette x light + dark x 390 / 768 / 1440 / 1860 through the contrast, no-overflow and focus-ring checks, and the 12 palettes
 * on Studio. A `loud` style's contrast miss is a WARNING (printed), its overflow and focus ring stay hard.
 *
 * Set `FY_BUTTON_SHOTS_DIR=<dir>` to keep the screenshots; `FY_BUTTON_THEMES_REPORT=<file>` writes the pass/fail table (markdown);
 * `FY_BUTTON_SHEET_DIR=<dir>` keeps `sheet-<style>-<390-dark|1440-light>.png` for the contact sheet.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { DEFAULT_PALETTE, PALETTES, STYLES, defaultPaletteOf } from '../../src/theme/catalog.ts';
import { cells, sharedChromium, visualScene } from '../support/browser/index.ts';
import { expectOnePrimary, onePrimary } from '../support/browser/one-primary.ts';
import { contrastRatio, luminance } from '../support/theme-matrix.ts';

setDefaultTimeout(60_000);

const scene = visualScene({ entry: 'fixtures/button-system-scene.tsx', from: import.meta.dir, shots: 'BUTTON' });
const shotsDir = process.env.FY_BUTTON_SHOTS_DIR ?? '';

const VARIANTS = [
  { name: '1440-light', width: 1_440, height: 900, phone: false, scheme: 'light' },
  { name: '1440-dark', width: 1_440, height: 900, phone: false, scheme: 'dark' },
  { name: '390-light', width: 390, height: 844, phone: true, scheme: 'light' },
  { name: '390-dark', width: 390, height: 844, phone: true, scheme: 'dark' },
] as const;
type Variant = (typeof VARIANTS)[number];

const open = async (
  variant: Variant,
  sceneName: string,
  theme: { style: string; palette: string } = { style: 'studio', palette: 'studio' },
) => {
  const context = await (await sharedChromium()).newContext({
    viewport: { width: variant.width, height: variant.height },
    colorScheme: variant.scheme,
    hasTouch: variant.phone,
    isMobile: variant.phone,
    deviceScaleFactor: variant.phone ? 2 : 1,
  });
  const tab = await context.newPage();
  await tab.goto(
    `${scene.origin()}/?style=${theme.style}&palette=${theme.palette}&mode=${variant.scheme}&scene=${sceneName}`,
  );
  await tab.waitForSelector('[data-case]');
  await tab.evaluate(async () => await document.fonts.ready);
  return { tab, close: async () => await context.close() };
};

interface Look {
  readonly opacity: string;
  readonly bg: string;
  readonly color: string;
  readonly border: string;
  readonly shadow: string;
  readonly height: number;
  readonly width: number;
  readonly fontSize: string;
  readonly fontWeight: string;
  readonly cursor: string;
}

const look = async (tab: Page, selector: string): Promise<Look> =>
  await tab.evaluate(sel => {
    const element = document.querySelector(sel);
    if (element === null) throw new Error(`no ${sel}`);
    const s = getComputedStyle(element);
    const r = element.getBoundingClientRect();
    return {
      opacity: s.opacity,
      bg: s.backgroundColor,
      color: s.color,
      border: s.borderTopColor,
      shadow: s.boxShadow,
      height: r.height,
      width: r.width,
      fontSize: s.fontSize,
      fontWeight: s.fontWeight,
      cursor: s.cursor,
    };
  }, selector);

/** The resolved colour of a token on the page, as the browser reports a computed colour. */
const token = async (tab: Page, name: string): Promise<string> =>
  await tab.evaluate(n => {
    const probe = document.createElement('i');
    probe.style.color = `var(${n})`;
    document.body.append(probe);
    const value = getComputedStyle(probe).color;
    probe.remove();
    return value;
  }, name);

const cell = (variant: string, size: string, state: string): string =>
  `[data-variant-row="${variant}"] [data-size-row="${size}"] [data-state="${state}"]`;

const TRANSPARENT = 'rgba(0, 0, 0, 0)';

describe('Onboarding O2: the button system', () => {
  for (const variant of cells(VARIANTS)) {
    it(`${variant.name}: every variant x size x state follows the rules`, async () => {
      const { tab, close } = await open(variant, 'matrix');
      try {
        const accent = await token(tab, '--accent');
        const accentFg = await token(tab, '--accent-fg');
        const err = await token(tab, '--err');
        const surface3 = await token(tab, '--surface-3');
        const muted = await token(tab, '--muted');
        const fg = await token(tab, '--fg');

        for (const v of ['primary', 'secondary', 'quiet', 'destructive', 'destructive-quiet']) {
          for (const size of ['sm', 'md', 'lg']) {
            // DISABLED: flat --surface-3 (quiet kinds stay unfilled) with --muted ink, and never faded.
            const disabled = await look(tab, cell(v, size, 'disabled'));
            expect(disabled.opacity, `${v} ${size} disabled is not faded`).toBe('1');
            expect(disabled.color, `${v} ${size} disabled ink`).toBe(muted);
            expect(disabled.bg, `${v} ${size} disabled fill`).toBe(
              v === 'quiet' || v === 'destructive-quiet' ? TRANSPARENT : surface3,
            );
            expect(disabled.cursor).toBe('not-allowed');

            // BUSY: keeps the variant's own colour, softened to 85%, and is NOT drawn as the disabled look.
            const rest = await look(tab, cell(v, size, 'rest'));
            const busy = await look(tab, cell(v, size, 'busy'));
            expect(busy.opacity, `${v} ${size} busy is softened to 85%`).toBe('0.85');
            expect(busy.bg, `${v} ${size} busy keeps its fill`).toBe(rest.bg);
            expect(busy.color, `${v} ${size} busy keeps its ink`).toBe(rest.color);
            expect(busy.bg).not.toBe(surface3);
            // The busy label is wider than the idle one only by the spinner's own slot: height is held.
            expect(Math.abs(busy.height - rest.height), `${v} ${size} busy height held`).toBeLessThanOrEqual(1);
          }
        }

        const primary = await look(tab, cell('primary', 'md', 'rest'));
        expect(primary.bg).toBe(accent);
        expect(primary.color).toBe(accentFg);
        const secondary = await look(tab, cell('secondary', 'md', 'rest'));
        expect(secondary.color, 'secondary ink is --fg').toBe(fg);
        expect(secondary.border).not.toBe(TRANSPARENT);
        const quiet = await look(tab, cell('quiet', 'md', 'rest'));
        expect(quiet.bg).toBe(TRANSPARENT);
        expect(quiet.border).toBe(TRANSPARENT);
        const destructive = await look(tab, cell('destructive', 'md', 'rest'));
        expect(destructive.bg, 'the confirm is the one filled --err').toBe(err);
        const startsDestructive = await look(tab, cell('destructive-quiet', 'md', 'rest'));
        expect(startsDestructive.bg).toBe(TRANSPARENT);
        expect(startsDestructive.color).toBe(err);

        // SIZES: lg is 48 px, 15 px / 600, never under 120 px wide; sm < md < lg.
        const lg = await look(tab, cell('primary', 'lg', 'rest'));
        expect(lg.height).toBeGreaterThanOrEqual(47.5);
        expect(lg.height).toBeLessThanOrEqual(48.5);
        expect(lg.fontSize).toBe('15px');
        expect(lg.fontWeight).toBe('600');
        expect(lg.width).toBeGreaterThanOrEqual(119.5);
        const md = await look(tab, cell('primary', 'md', 'rest'));
        const sm = await look(tab, cell('primary', 'sm', 'rest'));
        expect(sm.height).toBeLessThanOrEqual(md.height);
        expect(md.height).toBeLessThan(lg.height);
        if (variant.phone) expect(md.height, 'a 44 px touch target').toBeGreaterThanOrEqual(43.5);

        // THE OLD NAMES render as the new ones until O9 deletes them.
        const aliases: Array<[string, string, keyof Look]> = [
          ['ghost', 'quiet', 'bg'],
          ['ghost', 'quiet', 'color'],
          ['outline', 'secondary', 'color'],
        ];
        for (const [old, next, key] of aliases) {
          const a = await look(tab, `[data-alias="${old}"]`);
          const b = await look(tab, cell(next, 'md', 'rest'));
          expect(a[key], `${old} = ${next} (${key})`).toBe(b[key]);
        }

        // DANGER is NOT its new twin: until O9 it is drawn as on the base (226f2636af) — the bare .kt-btn (--surface fill, the
        // control shadow) with a 1px --err outline and --err ink. It is compared with the base's values, not with destructive-quiet.
        const danger = await look(tab, '[data-alias="danger"]');
        const bare = await look(tab, cell('secondary', 'md', 'rest'));
        expect(danger.border, 'danger keeps its --err outline').toBe(err);
        expect(danger.color, 'danger keeps its --err ink').toBe(err);
        expect(danger.bg, 'danger keeps the --surface fill').toBe(await token(tab, '--surface'));
        expect(danger.shadow, 'danger keeps the control shadow').toBe(bare.shadow);
        const dangerNext = await look(tab, cell('destructive-quiet', 'md', 'rest'));
        expect(danger.border, 'danger is not destructive-quiet').not.toBe(dangerNext.border);

        // A RAW button that is not a .kt-btn keeps the old fade (O9 removes it per call site); a .kt-btn stays flat.
        const plain = await look(tab, '[data-plain="disabled"]');
        expect(plain.opacity, 'a plain disabled button is faded to 55%').toBe('0.55');
        expect(plain.cursor).toBe('not-allowed');
        const flat = await look(tab, cell('secondary', 'md', 'disabled'));
        expect(flat.opacity, 'a .kt-btn disabled stays flat').toBe('1');

        if (shotsDir !== '') {
          await mkdir(shotsDir, { recursive: true });
          // A phone context paints only its own viewport: grow the viewport to the page so the capture holds every row.
          await tab.setViewportSize({
            width: variant.width,
            // The page itself does not scroll (the app shell owns that), so measure the scene's own box.
            height: await tab.evaluate(() =>
              Math.ceil((document.querySelector('[data-case]') as Element).getBoundingClientRect().bottom + 16),
            ),
          });
          await tab.locator('[data-case]').screenshot({ path: join(shotsDir, `matrix-${variant.name}.png`) });
        }
      } finally {
        await close();
      }
    });

    it(`${variant.name}: a disabled primary says why, and the step row holds exactly one primary`, async () => {
      const { tab, close } = await open(variant, 'row');
      try {
        await expectOnePrimary(tab);
        expect((await onePrimary(tab)).labels).toEqual(['Start ferret']);
        const info = await tab.evaluate(() => {
          const button = document.querySelector<HTMLButtonElement>(".kt-btn[data-variant='primary']");
          const id = button?.getAttribute('aria-describedby') ?? '';
          const line = id === '' ? null : document.getElementById(id);
          const rect = line?.getBoundingClientRect();
          return {
            disabled: button?.disabled,
            text: line?.textContent ?? null,
            visible: rect !== undefined && rect.width > 0 && rect.height > 0,
            color: line === null ? '' : getComputedStyle(line).color,
          };
        });
        expect(info.disabled).toBe(true);
        expect(info.text).toBe('Say what it should do');
        expect(info.visible, 'the reason is on screen').toBe(true);
        expect(info.color).toBe(await token(tab, '--warn'));
        if (shotsDir !== '') {
          await mkdir(shotsDir, { recursive: true });
          await tab.screenshot({ path: join(shotsDir, `reason-${variant.name}.png`) });
        }
      } finally {
        await close();
      }
    });
  }

  it('a keyboard focus draws the 2px ring on every variant, and the primary keeps its inside band', async () => {
    const { tab, close } = await open(VARIANTS[0], 'matrix');
    try {
      for (const v of ['primary', 'secondary', 'quiet', 'destructive', 'destructive-quiet']) {
        await tab.focus(cell(v, 'md', 'rest'));
        await tab.keyboard.press('Shift+Tab');
        await tab.keyboard.press('Tab');
        const outline = await tab.evaluate(
          sel => {
            const s = getComputedStyle(document.querySelector(sel) as Element);
            return { style: s.outlineStyle, width: s.outlineWidth };
          },
          cell(v, 'md', 'rest'),
        );
        expect(outline.style, `${v} focus ring`).toBe('solid');
        expect(parseFloat(outline.width), `${v} focus ring width`).toBeGreaterThanOrEqual(2);
      }
    } finally {
      await close();
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// OWNER ADD (F8214): every style x its default palette x both modes x four widths, and the 12 palettes on Studio.
// ---------------------------------------------------------------------------------------------------------------------

const reportFile = process.env.FY_BUTTON_THEMES_REPORT ?? '';
const sheetDir = process.env.FY_BUTTON_SHEET_DIR ?? '';

interface Finding {
  readonly check: 'contrast' | 'edge' | 'focus-ring' | 'overflow';
  readonly what: string;
}

type Rgba = readonly [number, number, number, number];

/** Everything the three checks need, read in the page: colours resolved to 8-bit RGBA through a canvas (any colour syntax). */
const measureTheme = async (tab: Page): Promise<Finding[]> => {
  const raw = await tab.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
    const rgba = (colour: string): number[] => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = '#000';
      ctx.fillStyle = colour;
      ctx.fillRect(0, 0, 1, 1);
      return Array.from(ctx.getImageData(0, 0, 1, 1).data);
    };
    const pageBg = rgba(getComputedStyle(document.body).backgroundColor);
    const out: Array<Record<string, unknown>> = [];
    const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-variant-row] button[data-state]'));
    for (const button of buttons) {
      const s = getComputedStyle(button);
      out.push({
        id: `${button.closest('[data-variant-row]')?.getAttribute('data-variant-row')}/${button.closest('[data-size-row]')?.getAttribute('data-size-row')}/${button.getAttribute('data-state')}`,
        state: button.getAttribute('data-state'),
        bg: rgba(s.backgroundColor),
        ink: rgba(s.color),
        edge: rgba(s.borderTopColor),
        edgeWidth: parseFloat(s.borderTopWidth),
        pageBg,
        opacity: parseFloat(s.opacity),
      });
    }
    return { out, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
  });
  const over = (top: Rgba, below: Rgba): Rgba => {
    const a = top[3] / 255;
    return [0, 1, 2]
      .map(i => Math.round((top[i] as number) * a + (below[i] as number) * (1 - a)))
      .concat([255]) as unknown as Rgba;
  };
  const lum = (c: Rgba): number => luminance(c[0], c[1], c[2]);
  const findings: Finding[] = [];
  if (raw.overflow > 0) findings.push({ check: 'overflow', what: `the page scrolls sideways by ${raw.overflow}px` });
  for (const b of raw.out as Array<{
    id: string;
    state: string;
    bg: Rgba;
    ink: Rgba;
    edge: Rgba;
    edgeWidth: number;
    pageBg: Rgba;
  }>) {
    // Disabled controls are exempt (WCAG 1.4.3 inactive component); a busy one is the same colours as rest at 85%.
    if (b.state === 'disabled' || b.state === 'busy') continue;
    const page = over(b.pageBg, [255, 255, 255, 255]);
    const fill = over(b.bg, page);
    const ratio = contrastRatio(lum(over(b.ink, fill)), lum(fill));
    if (ratio < 4.5)
      findings.push({ check: 'contrast', what: `${b.id} label ${ratio.toFixed(2)}:1 on its fill (needs 4.5)` });
    // A secondary's edge (or its fill) must be 3:1 against what is behind it.
    if (b.id.startsWith('secondary/')) {
      const edgeColour = b.edgeWidth > 0 ? over(b.edge, fill) : fill;
      const edge = Math.max(contrastRatio(lum(edgeColour), lum(page)), contrastRatio(lum(fill), lum(page)));
      if (edge < 3)
        findings.push({ check: 'edge', what: `${b.id} edge/fill ${edge.toFixed(2)}:1 against the page (needs 3)` });
    }
  }
  return findings;
};

/** Tab to each variant's md rest button; its focus indicator must be drawn, >= 2px wide and >= 3:1 against what it sits on. */
const focusFindings = async (tab: Page): Promise<Finding[]> => {
  const findings: Finding[] = [];
  for (const v of ['primary', 'secondary', 'quiet', 'destructive', 'destructive-quiet']) {
    await tab.focus(cell(v, 'md', 'rest'));
    await tab.keyboard.press('Shift+Tab');
    await tab.keyboard.press('Tab');
    const ring = await tab.evaluate(
      sel => {
        const element = document.querySelector(sel) as HTMLElement;
        // The ring and its band ease in (box-shadow transitions): force the style, then run those transitions to their end, so the
        // settled values are the ones read (no sleep, and the same end state the 450 ms wait reached).
        void getComputedStyle(element).outlineWidth;
        for (const animation of document.getAnimations()) {
          try {
            animation.finish();
          } catch {
            // an endless animation has no end to run to
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
        const rgba = (colour: string): number[] => {
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = '#000';
          ctx.fillStyle = colour;
          ctx.fillRect(0, 0, 1, 1);
          return Array.from(ctx.getImageData(0, 0, 1, 1).data);
        };
        const s = getComputedStyle(element);
        return {
          focused: document.activeElement === element,
          style: s.outlineStyle,
          width: parseFloat(s.outlineWidth),
          ring: rgba(s.outlineColor),
          fill: rgba(s.backgroundColor),
          // The band: the FIRST inset, blur-0, zero-offset shadow, opaque and the colour of --surface.
          band: (() => {
            const probe = document.createElement('i');
            probe.style.color = 'var(--surface)';
            document.body.append(probe);
            const surface = getComputedStyle(probe).color;
            probe.remove();
            const first = /(rgba?\([^)]*\))\s+(-?[\d.]+)px\s+(-?[\d.]+)px\s+(-?[\d.]+)px\s+(-?[\d.]+)px\s+inset/.exec(
              s.boxShadow,
            );
            return (
              first !== null &&
              first[2] === '0' &&
              first[3] === '0' &&
              first[4] === '0' &&
              rgba(first[1] as string)[3] === 255 &&
              rgba(first[1] as string).join() === rgba(surface).join()
            );
          })(),
          pageBg: rgba(getComputedStyle(document.body).backgroundColor),
          offset: parseFloat(s.outlineOffset),
          shadow: s.boxShadow,
        };
      },
      cell(v, 'md', 'rest'),
    );
    const label = `${v}/md/rest`;
    // A FILLED variant keeps the 1px --surface band under its inside ring (design-system.css): without it the ring sits on its own fill.
    if (ring.focused && (v === 'primary' || v === 'destructive') && !ring.band)
      findings.push({
        check: 'focus-ring',
        what: `${v}/md/rest lost its opaque --surface band under the ring (box-shadow: ${ring.shadow})`,
      });
    if (!ring.focused) findings.push({ check: 'focus-ring', what: `${label} did not take keyboard focus` });
    else if (ring.style === 'none' || ring.width < 2)
      findings.push({
        check: 'focus-ring',
        what: `${label} ring ${ring.style} ${ring.width}px (needs a drawn ring >= 2px)`,
      });
    else {
      const l = (c: number[]): number => luminance(c[0] as number, c[1] as number, c[2] as number);
      const over = (top: number[], below: number[]): number[] => {
        const a = (top[3] as number) / 255;
        return [0, 1, 2].map(i => Math.round((top[i] as number) * a + (below[i] as number) * (1 - a)));
      };
      const page = over(ring.pageBg, [255, 255, 255]);
      const behind = ring.offset < 0 ? over(ring.fill, page) : page;
      const ratio = contrastRatio(l(over(ring.ring, behind)), l(behind));
      // A filled variant keeps a 1px --surface band between ring and fill (design-system.css), so it is read against the page.
      const against = v === 'primary' || v === 'destructive' ? contrastRatio(l(over(ring.ring, page)), l(page)) : ratio;
      if (Math.max(ratio, against) < 3)
        findings.push({
          check: 'focus-ring',
          what: `${label} ring ${Math.max(ratio, against).toFixed(2)}:1 (needs 3)`,
        });
    }
  }
  return findings;
};

interface Row {
  readonly style: string;
  readonly palette: string;
  readonly mode: string;
  readonly width: number;
  readonly loud: boolean;
  readonly hard: Finding[];
  readonly warn: Finding[];
}
const rows: Row[] = [];
const faces = new Set<string>();

/**
 * Every width x scheme the theme matrix covers. `cells()` runs one phone-light row and one desktop-dark row of them (the first of
 * each: 390 light, then 768 dark, the narrowest desktop and so the tightest wrap) and all of them under FY_VISUAL_GRID=full.
 * The focus ring does not depend on the width, so it is read in every cell that runs.
 */
const GRID = [390, 768, 1_440, 1_860].flatMap(width =>
  (['light', 'dark'] as const).map(scheme => ({ width, scheme, height: 1_400, phone: width === 390 })),
);
type Cell = (typeof GRID)[number];

/** One live page per width, opened on first use (the helper opens nothing until `.get()`) and reused by every style, palette and scheme at that width. */
const livePages = new Map(
  [390, 768, 1_440, 1_860].map(width => [
    width,
    scene.page({ width, scheme: 'light', height: 1_400, phone: width === 390 }, { context: { deviceScaleFactor: 1 } }),
  ]),
);
const liveAt = (cell: Cell) => livePages.get(cell.width) as ReturnType<typeof scene.page>;

/** Wear a look on the live page, as the app itself does (three attributes on the root), and let it finish easing in. */
const wear = async (tab: Page, style: string, palette: string, mode: string): Promise<void> => {
  await tab.evaluate(
    async ([s, p, m]) => {
      const root = document.documentElement;
      root.setAttribute('data-style', s as string);
      root.setAttribute('data-palette', p as string);
      root.setAttribute('data-mode', m as string);
      void getComputedStyle(root).color;
      await document.fonts.ready;
      for (const animation of document.getAnimations()) {
        try {
          animation.finish();
        } catch {
          // an endless animation has no end to run to
        }
      }
    },
    [style, palette, mode] as const,
  );
};

const runTheme = async (style: string, palette: string, cell: Cell, loud: boolean): Promise<void> => {
  const { page: tab, run } = await liveAt(cell).get();
  if (!(await tab.evaluate(() => document.querySelector('[data-case="matrix"]') !== null))) {
    await run.goto(`/?style=${style}&palette=${palette}&mode=${cell.scheme}&scene=matrix`);
    await tab.waitForSelector('[data-case]');
  }
  await wear(tab, style, palette, cell.scheme);
  const measured = await measureTheme(tab);
  const focus = await focusFindings(tab);
  const all = [...measured, ...focus];
  faces.add(
    await tab.evaluate(
      () =>
        getComputedStyle(document.querySelector('.kt-btn') as Element).borderRadius +
        '|' +
        getComputedStyle(document.querySelector('.kt-btn') as Element).fontFamily,
    ),
  );
  const hard = all.filter(f => f.check === 'overflow' || f.check === 'focus-ring' || !loud);
  const warn = all.filter(f => !hard.includes(f));
  rows.push({ style, palette, mode: cell.scheme, width: cell.width, loud, hard, warn });
  if (
    sheetDir !== '' &&
    palette === defaultPaletteOf(style as never) &&
    ((cell.width === 390 && cell.scheme === 'dark') || (cell.width === 1_440 && cell.scheme === 'light'))
  )
    await scene.open(cell, async (sheet, sheetRun) => {
      await sheetRun.goto(`/?style=${style}&palette=${palette}&mode=${cell.scheme}&scene=sheet`);
      await sheet.waitForSelector('[data-case]');
      await mkdir(sheetDir, { recursive: true });
      await sheet
        .locator('[data-case]')
        .screenshot({ path: join(sheetDir, `sheet-${style}-${cell.width}-${cell.scheme}.png`) });
    });
};

describe('Onboarding O2 / F8214: the button system fits every style, palette, mode and width', () => {
  for (const style of STYLES) {
    for (const cell of cells(GRID)) {
      it(`${style.id} (${defaultPaletteOf(style.id)}) ${cell.width} ${cell.scheme}: contrast, no overflow, focus ring`, async () => {
        await runTheme(style.id, defaultPaletteOf(style.id), cell, style.loud === true);
        const mine = rows.filter(
          r =>
            r.style === style.id &&
            r.mode === cell.scheme &&
            r.width === cell.width &&
            r.palette === defaultPaletteOf(style.id),
        );
        const failed = mine.flatMap(r => r.hard.map(f => `${r.width}: [${f.check}] ${f.what}`));
        expect(failed, `${style.id} ${cell.width} ${cell.scheme}`).toEqual([]);
      });
    }
  }

  // The default palette is the style row above (Studio's own), so it is not repeated here.
  for (const palette of PALETTES.filter(candidate => candidate.id !== DEFAULT_PALETTE)) {
    for (const cell of cells(GRID)) {
      it(`studio x ${palette.id} ${cell.width} ${cell.scheme}: the palette spot-check`, async () => {
        await runTheme('studio', palette.id, cell, false);
        const mine = rows.filter(
          r => r.style === 'studio' && r.mode === cell.scheme && r.width === cell.width && r.palette === palette.id,
        );
        const failed = mine.flatMap(r => r.hard.map(f => `${r.width}: [${f.check}] ${f.what}`));
        expect(failed, `studio ${palette.id} ${cell.width} ${cell.scheme}`).toEqual([]);
      });
    }
  }

  it('the styles really are applied (the matrix is not measuring one look 34 times) and the table is written', async () => {
    expect(faces.size, 'distinct button looks across styles').toBeGreaterThan(3);
    const table = [
      '| style | palette | mode | widths | result |',
      '| --- | --- | --- | --- | --- |',
      ...Array.from(new Set(rows.map(r => `${r.style}|${r.palette}|${r.mode}`))).map(key => {
        const mine = rows.filter(r => `${r.style}|${r.palette}|${r.mode}` === key);
        const [style, palette, mode] = key.split('|');
        const hard = Array.from(new Set(mine.flatMap(r => r.hard.map(f => `${r.width} ${f.check}`))));
        const warn = Array.from(new Set(mine.flatMap(r => r.warn.map(f => `${r.width} ${f.check}`))));
        const result =
          hard.length > 0 ? `FAIL: ${hard.join('; ')}` : warn.length > 0 ? `PASS (warn: ${warn.join('; ')})` : 'PASS';
        return `| ${style} | ${palette} | ${mode} | ${Array.from(new Set(mine.map(r => r.width))).join(' ')} | ${result} |`;
      }),
    ].join('\n');
    if (reportFile !== '') await Bun.write(reportFile, table + '\n');
    expect(rows.length).toBeGreaterThan(0);
  });
});
