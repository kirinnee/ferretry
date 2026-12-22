/**
 * THE STYLE-KIT PROBE: one page, one read, one reader of motion, one reader of paint (`integration/style-kits.visual.test.ts`
 * is its only user; the expected values live in `style-kit-table.ts`).
 *
 * Eight test files used to open the same theme-matrix specimen in a fresh browser page for every look, wait out its transitions
 * with a fixed sleep, and each carry its own copy of this probe. Now the specimen is loaded ONCE per width and `look()` switches
 * style, palette, scheme and texture on it, so a read costs milliseconds instead of a page load.
 *
 * Every page this module touches is left clean by the next `look()`: whatever a test injects carries `data-kit-test`, and
 * `look()` removes it, the root's texture and motion switches, any media emulation and the focus.
 */
import { expect } from 'bun:test';
import type { CDPSession, Page } from 'playwright-core';
import { COLOUR_TOOLS, type LivePage, settled } from './browser/index.ts';

export const MODES = ['light', 'dark'] as const;
export type Mode = (typeof MODES)[number];

/** One cell of a width x scheme matrix, in the shape `cells()` reads. */
export interface Cell {
  readonly name: string;
  readonly width: number;
  readonly scheme: Mode;
}
export const cellRows = (widths: readonly number[], modes: readonly Mode[] = MODES): readonly Cell[] =>
  widths.flatMap(width => modes.map(scheme => ({ name: `${width}-${scheme}`, width, scheme })));

/** The two widths every kit is read at: a desktop and a phone. */
export const WIDTHS = { desktop: 1_280, phone: 390 } as const;

/** The default palette of each style: what a person gets when they pick it (T1's table). */
export const PALETTE: Readonly<Record<string, string>> = {
  studio: 'studio',
  geist: 'geist',
  genz: 'vaporwave',
  antiposh: 'vintage',
  lucid: 'studio',
  briefing: 'briefing',
  neo: 'neo',
  raw: 'neo',
  retro: 'geist',
  pixel: 'hacker',
  glass: 'studio',
  neumorphism: 'studio',
  swiss: 'geist',
  exaggerated: 'studio',
  mission: 'mission',
  hud: 'mission',
};

export const px = (value: unknown): number => Number.parseFloat(String(value));
/** A custom property is read back as authored or as the browser normalises it (`120ms` or `.12s`): compare the time. */
export const milliseconds = (value: string): number =>
  value.endsWith('ms') ? Number.parseFloat(value) : Math.round(Number.parseFloat(value) * 1_000);
export const near = (actual: number | undefined, expected: number, digits = 1): void =>
  expect(actual ?? Number.NaN).toBeCloseTo(expected, digits);

/* ------------------------------------------------------------------------------------------------------------------------
   THE PAGE
   ------------------------------------------------------------------------------------------------------------------------ */

/** Every request the page made that was not its own (the grain is an inline data URI, so none is expected). */
export const refused: string[] = [];
const prepared = new WeakSet<Page>();
const cdp = new WeakMap<Page, CDPSession>();
const transparencyEmulated = new WeakSet<Page>();

/** The specimen page of a live context, loaded once: the first call navigates, every later call returns it as it is. */
export async function kitPage(live: LivePage): Promise<Page> {
  const { page, run } = await live.get();
  if (!prepared.has(page)) {
    prepared.add(page);
    page.on('requestfailed', request => refused.push(request.url()));
    await run.goto('/');
    await page.waitForSelector('[role="menu"] [role="menuitem"]');
    await page.evaluate(COLOUR_TOOLS);
  }
  return page;
}

export interface Look {
  readonly style: string;
  readonly mode: Mode;
  /** Defaults to the style's own palette. */
  readonly palette?: string;
  readonly texture?: boolean;
}

/** Leaves the page as a fresh load of the specimen would be: nothing injected, no media emulation, no focus. */
async function clean(page: Page): Promise<void> {
  await page.evaluate(() => {
    for (const node of document.querySelectorAll('[data-kit-test]')) node.remove();
    const root = document.documentElement;
    root.removeAttribute('data-texture');
    root.removeAttribute('data-motion');
    (document.activeElement as HTMLElement | null)?.blur();
  });
  await page.emulateMedia({ reducedMotion: null });
  if (transparencyEmulated.delete(page)) await emulateTransparency(page, 'no-preference');
}

/**
 * The look a control read last asked for, per page. A read of many swatches on one page style needs the page switched ONCE; `look()`
 * forgets it, so a page that anything else restyled is always switched again.
 */
export const controlLook = new WeakMap<Page, string>();

/** One style on a palette (its own unless named), in a scheme, with the real motion running; transitions finished. */
export async function look(page: Page, wanted: Look): Promise<void> {
  controlLook.delete(page);
  await clean(page);
  await page.emulateMedia({ colorScheme: wanted.mode });
  await page.evaluate(
    ([style, palette, mode, texture]) => {
      const root = document.documentElement;
      root.setAttribute('data-style', style as string);
      root.setAttribute('data-palette', palette as string);
      root.setAttribute('data-mode', mode as string);
      if (texture === true) root.setAttribute('data-texture', 'on');
    },
    [wanted.style, wanted.palette ?? PALETTE[wanted.style] ?? 'studio', wanted.mode, wanted.texture === true] as const,
  );
  await settled(page);
}

/** The media feature Playwright has no switch for (`prefers-reduced-transparency`). */
export async function emulateTransparency(page: Page, value: 'reduce' | 'no-preference'): Promise<void> {
  let session = cdp.get(page);
  if (session === undefined) {
    session = await page.context().newCDPSession(page);
    cdp.set(page, session);
  }
  await session.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value }] });
  if (value === 'reduce') transparencyEmulated.add(page);
}

/** Adds a stylesheet that the next `look()` takes away again. */
export const addCss = (page: Page, css: string): Promise<void> =>
  page.evaluate(text => {
    const style = document.createElement('style');
    style.setAttribute('data-kit-test', '');
    style.textContent = text;
    document.head.append(style);
  }, css);

/* ------------------------------------------------------------------------------------------------------------------------
   THE CONTRACT READ: everything a kit claims, as computed values
   ------------------------------------------------------------------------------------------------------------------------ */

export interface Read {
  layers0: string;
  layersGradients: number;
  tailGradients: string[];
  layersNonNone: string[];
  layersJoined: string;
  patternImage: string;
  patternSize: string;
  patternDisplay: string;
  patternGradients: number;
  bgRepeat0: string;
  bgColor: string;
  panelTexture: string;
  panelEdge: string;
  grain: { image: string; opacity: number; blend: string };
  panel: { layers: string[]; shadow: boolean; radius: string; style: string };
  groupBlur: string;
  menuRadius: string;
  textareaRadius: string;
  button: {
    radius: number;
    gradient: boolean;
    blur: string;
    style: string;
    image: string;
    insets: number;
    height: number;
  };
  primary: { image: string; insets: number };
  field: { gradient: boolean; shadow: boolean; radius: string; style: string; image: string; insets: number };
  h1: { case: string; rule: string; weight: string; size: number; family: string };
  h2: { rule: string };
  pre: { radius: string; shadow: string; inset: boolean; border: string };
  quote: { left: string; bg: boolean; radius: string; pad: number; italic: string };
  th: { case: string; weight: string; bg: boolean };
  td: { left: string; leftFull: string; bottom: string; bottomFull: string };
  link: { line: string; lineStyle: string; lineFull: string; weight: string; bg: boolean; radius: string };
  marker: string;
  spinner: {
    animation: string;
    markAnimation: string;
    ring: string;
    arc: string;
    track: string;
    parts: string[];
    sizesWH: string[];
    sizesW: string[];
    rx: string;
    stroke: string;
    sweep: string;
    trackDash: string;
    arcDash: string;
    p1Fill: string;
    p1Dash: string;
  };
  hm: { shape: string; edge: string; radius: string; stroke: string; header: string; alpha: string };
  motion: { fast: string; base: string; slow: string; pop: string; press: string; pick: string; ease: string };
  focusOffset: string;
  titleBar: boolean;
  gradients: {
    panels: number;
    header: number;
    btn: number;
    input: number;
    composer: number;
    badge: number;
    choice: number;
  };
  navActive: { radius: string; bg: string; color: string; shadow: string };
  ink: { fg: string; bg: string };
  navSelBg: string;
  accentSoft: string;
  prosePx: number;
  displayRem: number;
}

/** The whole contract of the page as it stands now. */
export const readContract = (page: Page): Promise<Read> =>
  page.evaluate(() => {
    const q = (selector: string): Element => document.querySelector(selector) as Element;
    const cs = (el: Element, pseudo?: string): CSSStyleDeclaration => getComputedStyle(el, pseudo);
    const root = getComputedStyle(document.documentElement);
    const token = (name: string): string => root.getPropertyValue(name).trim();
    const body = cs(document.body);
    const spinner = q('[data-probe="spinner"] svg');
    const part = (n: number): CSSStyleDeclaration => cs(q(`[data-probe="spinner"] .fy-spinner__p${n}`));
    const ring = cs(q('[data-probe="spinner"] .fy-spinner-ring'));
    const arc = cs(q('[data-probe="spinner"] .fy-spinner-arc'));
    const track = cs(q('[data-probe="spinner"] .fy-spinner-track'));
    const h1 = cs(q('.md h1'));
    const pre = cs(q('.md pre'));
    const quote = cs(q('.md blockquote'));
    const th = cs(q('.md th'));
    const td = cs(q('.md td'));
    const a = cs(q('.md a'));
    const panel = cs(q('.kt-panel'));
    const button = cs(q('.kt-btn:not([data-variant])'));
    const primary = cs(q('.kt-btn[data-variant="primary"]'));
    const field = cs(q('input.kt-input'));
    const nav = cs(q('[data-probe="nav"] .fy-tab--active'));
    const before = cs(document.documentElement, '::before');
    const after = cs(document.body, '::after');
    // A computed list of layers splits at the commas that are not inside a function call (a gradient holds many).
    const split = (value: string): string[] => {
      const out: string[] = [];
      let depth = 0;
      let from = 0;
      for (let i = 0; i < value.length; i += 1) {
        if (value[i] === '(') depth += 1;
        else if (value[i] === ')') depth -= 1;
        else if (value[i] === ',' && depth === 0) {
          out.push(value.slice(from, i).trim());
          from = i + 1;
        }
      }
      out.push(value.slice(from).trim());
      return out;
    };
    const layers = split(body.backgroundImage);
    const insets = (shadow: string): number =>
      shadow.split(/,(?![^()]*\))/u).filter(layer => /inset/u.test(layer)).length;
    const isGradient = (el: Element): boolean => /gradient/u.test(getComputedStyle(el).backgroundImage);
    const gradientsOn = (selector: string): number =>
      [...document.querySelectorAll(selector)].filter(isGradient).length;
    // A palette token as the colour it paints (through a probe element, so the string is the browser's own).
    const paints = (name: string): string => {
      const probe = document.createElement('i');
      probe.style.backgroundColor = `var(${name})`;
      document.body.append(probe);
      const colour = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return colour;
    };
    // The specimen has no group pane of its own: a real one is built (a top-level section panel) and read, then removed.
    const pane = document.createElement('section');
    pane.className = 'kt-panel';
    document.body.append(pane);
    const groupBlur = getComputedStyle(pane).backdropFilter;
    pane.remove();
    const display = Math.max(
      ...[...document.querySelectorAll('[data-specimen] h1, .fy-page h1')].map(h =>
        Number.parseFloat(getComputedStyle(h).fontSize),
      ),
    );
    const clear = 'rgba(0, 0, 0, 0)';
    const svgProp = (style: CSSStyleDeclaration, name: string): string =>
      String((style as unknown as Record<string, unknown>)[name]);
    return {
      layers0: layers[0] ?? '',
      layersGradients: layers.filter(layer => /gradient\(/u.test(layer)).length,
      tailGradients: layers.slice(1).filter(layer => /gradient\(/u.test(layer)),
      layersNonNone: layers.filter(layer => layer !== 'none'),
      layersJoined: layers.join(','),
      // THE STYLE'S PATTERN is drawn only by Settings > Appearance > Background texture, on the one fixed layer under the page.
      patternImage: before.backgroundImage,
      patternSize: before.backgroundSize,
      patternDisplay: before.display,
      patternGradients: before.backgroundImage.match(/gradient\(/gu)?.length ?? 0,
      bgRepeat0: (body.backgroundRepeat.split(',')[0] ?? '').trim(),
      bgColor: body.backgroundColor,
      panelTexture: panel.backgroundImage,
      panelEdge: token('--panel-edge'),
      grain: { image: after.backgroundImage, opacity: Number(after.opacity), blend: after.mixBlendMode },
      panel: {
        layers: split(panel.backgroundImage).filter(layer => layer !== 'none'),
        shadow: panel.boxShadow !== 'none',
        radius: panel.borderTopLeftRadius,
        style: panel.borderTopStyle,
      },
      groupBlur,
      menuRadius: cs(q('[role="menu"]')).borderTopLeftRadius,
      textareaRadius: cs(q('[data-probe="textarea"]')).borderTopLeftRadius,
      button: {
        radius: Number.parseFloat(button.borderTopLeftRadius),
        gradient: /gradient/u.test(button.backgroundImage),
        blur: button.backdropFilter,
        style: button.borderTopStyle,
        image: button.backgroundImage,
        insets: insets(button.boxShadow),
        height: Number.parseFloat(button.height),
      },
      primary: { image: primary.backgroundImage, insets: insets(primary.boxShadow) },
      field: {
        gradient: /gradient/u.test(field.backgroundImage),
        shadow: field.boxShadow !== 'none',
        radius: field.borderTopLeftRadius,
        style: field.borderTopStyle,
        image: field.backgroundImage,
        insets: insets(field.boxShadow),
      },
      h1: {
        case: h1.textTransform,
        rule: `${h1.borderBottomWidth} ${h1.borderBottomStyle}`,
        weight: h1.fontWeight,
        size: Number.parseFloat(h1.fontSize),
        family: h1.fontFamily,
      },
      h2: { rule: token('--md-h2-rule') },
      pre: {
        radius: pre.borderTopLeftRadius,
        shadow: pre.boxShadow,
        inset: /inset/u.test(pre.boxShadow),
        border: `${pre.borderTopWidth} ${pre.borderTopStyle}`,
      },
      quote: {
        left: `${quote.borderLeftStyle} ${quote.borderLeftWidth}`,
        bg: quote.backgroundColor !== clear,
        radius: quote.borderTopLeftRadius,
        pad: Number.parseFloat(quote.paddingLeft),
        italic: quote.fontStyle,
      },
      th: { case: th.textTransform, weight: th.fontWeight, bg: th.backgroundColor !== clear },
      td: {
        left: td.borderLeftStyle,
        leftFull: `${td.borderLeftStyle} ${td.borderLeftWidth}`,
        bottom: td.borderBottomStyle,
        bottomFull: `${td.borderBottomStyle} ${td.borderBottomWidth}`,
      },
      link: {
        line: a.textDecorationLine,
        lineStyle: `${a.textDecorationLine} ${a.textDecorationStyle}`,
        lineFull: `${a.textDecorationLine} ${a.textDecorationStyle} ${a.textDecorationThickness}`,
        weight: a.fontWeight,
        bg: a.backgroundColor !== clear,
        radius: a.borderTopLeftRadius,
      },
      marker: cs(q('.md ul')).listStyleType,
      spinner: {
        animation: `${cs(spinner).animationName} ${cs(spinner).animationDuration} ${cs(spinner).animationTimingFunction}`,
        markAnimation: cs(spinner).animationName,
        ring: ring.display,
        arc: arc.display,
        track: track.display,
        parts: [1, 2, 3, 4].map(n => part(n).display),
        sizesWH: [1, 2, 3, 4].map(n => `${part(n).width}x${part(n).height}`),
        sizesW: [1, 2, 3, 4].map(n => part(n).width),
        rx: svgProp(part(1), 'rx'),
        stroke: arc.strokeWidth,
        sweep: arc.strokeDasharray,
        trackDash: track.strokeDasharray,
        arcDash: arc.strokeDasharray,
        p1Fill: part(1).fill,
        p1Dash: part(1).strokeDasharray,
      },
      hm: {
        shape: token('--hm-shape'),
        edge: token('--hm-edge'),
        radius: token('--hm-radius'),
        stroke: token('--hm-stroke'),
        header: token('--hm-header'),
        alpha: token('--hm-node-fill-alpha'),
      },
      motion: {
        fast: token('--motion-fast'),
        base: token('--motion-base'),
        slow: token('--motion-slow'),
        pop: token('--motion-pop'),
        press: token('--press-translate'),
        pick: token('--select-pop'),
        ease: token('--ease-standard'),
      },
      focusOffset: token('--focus-offset'),
      titleBar: [...document.querySelectorAll('.kt-panel__header')].some(isGradient),
      gradients: {
        panels: gradientsOn('.kt-panel'),
        header: gradientsOn('.kt-panel__header'),
        btn: gradientsOn('.kt-btn'),
        input: gradientsOn('.kt-input'),
        composer: gradientsOn('.kt-composer'),
        badge: gradientsOn('.kt-badge'),
        choice: gradientsOn('.fy-cc__card'),
      },
      navActive: { radius: nav.borderTopLeftRadius, bg: nav.backgroundColor, color: nav.color, shadow: nav.boxShadow },
      ink: { fg: paints('--fg'), bg: paints('--bg') },
      navSelBg: paints('--nav-sel-bg'),
      accentSoft: paints('--accent-soft'),
      prosePx: Number.parseFloat(cs(q('.md p')).fontSize),
      displayRem: display / Number.parseFloat(root.fontSize),
    };
  });

/* ------------------------------------------------------------------------------------------------------------------------
   THE EXPECTED VALUES: a tiny matcher grammar, so a style's row is data
   ------------------------------------------------------------------------------------------------------------------------ */

export interface Ctx {
  readonly mode: Mode;
  readonly phone: boolean;
}
type Later<T> = T | ((c: Ctx) => T);
const later = <T>(value: Later<T>, c: Ctx): T => (typeof value === 'function' ? (value as (c: Ctx) => T)(c) : value);
const num = (value: unknown): number => Number.parseFloat(String(value));

export interface Matcher {
  readonly run: (actual: unknown, why: string | undefined, c: Ctx) => void;
}
export const is = (want: Later<unknown>): Matcher => ({ run: (a, w, c) => expect(a, w).toBe(later(want, c)) });
export const not = (want: Later<unknown>): Matcher => ({ run: (a, w, c) => expect(a, w).not.toBe(later(want, c)) });
export const deep = (want: Later<unknown>): Matcher => ({ run: (a, w, c) => expect(a, w).toEqual(later(want, c)) });
export const re = (want: RegExp): Matcher => ({ run: (a, w) => expect(a as string, w).toMatch(want) });
export const nre = (want: RegExp): Matcher => ({ run: (a, w) => expect(a as string, w).not.toMatch(want) });
export const sw = (want: string): Matcher => ({ run: (a, w) => expect(a as string, w).toStartWith(want) });
export const has = (want: string): Matcher => ({ run: (a, w) => expect(a as string, w).toContain(want) });
export const ge = (want: Later<number>): Matcher => ({
  run: (a, w, c) => expect(num(a), w).toBeGreaterThanOrEqual(later(want, c)),
});
export const gt = (want: Later<number>): Matcher => ({
  run: (a, w, c) => expect(num(a), w).toBeGreaterThan(later(want, c)),
});
export const le = (want: Later<number>): Matcher => ({
  run: (a, w, c) => expect(num(a), w).toBeLessThanOrEqual(later(want, c)),
});
export const lt = (want: Later<number>): Matcher => ({
  run: (a, w, c) => expect(num(a), w).toBeLessThan(later(want, c)),
});
export const close = (want: number, digits = 2): Matcher => ({
  run: (a, w) => expect(num(a), w).toBeCloseTo(want, digits),
});
/** A time custom property, however the browser spelled it. */
export const ms = (want: number): Matcher => ({ run: (a, w) => expect(milliseconds(String(a)), w).toBe(want) });
/** The same members, in any order and any count. */
export const sameSet = (want: readonly unknown[]): Matcher => ({
  run: (a, w) => expect(new Set(a as unknown[]), w).toEqual(new Set(want)),
});
export const oneOf = (want: readonly unknown[]): Matcher => ({ run: (a, w) => expect(want, w).toContain(a) });

type Only = 'light' | 'dark' | 'phone' | 'desktop';
/** `[where, matcher, why?, only?]`: `where` is a dotted path into the read, or a function of it. */
export type Check<R> = readonly [
  where: string | ((read: R, c: Ctx) => unknown),
  want: Matcher,
  why?: string,
  only?: Only,
];

const at = (from: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((value, key) => (value as Record<string, unknown> | undefined)?.[key], from);

/** Runs a row of expected values against a read. A check with `only` is skipped in the cells it does not name. */
export function runChecks<R>(read: R, checks: readonly Check<R>[], c: Ctx): void {
  for (const [where, want, why, only] of checks) {
    if (only !== undefined && only !== c.mode && only !== (c.phone ? 'phone' : 'desktop')) continue;
    want.run(typeof where === 'function' ? where(read, c) : at(read, where), why, c);
  }
}

/* ------------------------------------------------------------------------------------------------------------------------
   MOTION: what the engine is DOING, not what the sheet declares
   ------------------------------------------------------------------------------------------------------------------------ */

export interface MarkRead {
  /** Every running CSS animation of the mark: the svg itself (`mark`) and its parts (`p1`..`p4`). */
  readonly active: readonly {
    readonly target: string;
    readonly name: string;
    readonly state: string;
    readonly delay: number;
    readonly duration: number;
    readonly iterations: string;
    readonly easing: string;
  }[];
  /** The mark's rotation in degrees at each sample time (0..360). */
  readonly angle: readonly number[];
  readonly markOpacity: readonly number[];
  /** Each part's opacity at each sample time. */
  readonly opacity: Readonly<Record<string, readonly number[]>>;
  /** Each part's computed transform at each sample time, as [scaleX, scaleY, translateX, translateY]. */
  readonly xf: Readonly<Record<string, readonly (readonly number[])[]>>;
  /** Each part's computed display. */
  readonly display: readonly string[];
  /** Each part's box (x, y, width, height) at rest (time 0). */
  readonly box: Readonly<Record<string, readonly number[]>>;
}

const KILL_ANIMATIONS =
  ".fy-spinner.fy-spinner.fy-spinner, .fy-spinner.fy-spinner [class*='fy-spinner__p'] { animation-name: none !important; }";

/** The live animation list of the mark at `selector`, then every one paused at the same fixed times and read back. */
export const readMark = (page: Page, selector: string, times: readonly number[], disable = false): Promise<MarkRead> =>
  page.evaluate(
    ([target, sampleAt, kill, css]) => {
      let injected: HTMLStyleElement | undefined;
      if (kill) {
        injected = document.createElement('style');
        injected.textContent = css as string;
        document.head.append(injected);
      }
      const svg = document.querySelector(target as string) as SVGElement;
      const parts = [1, 2, 3, 4].map(n => svg.querySelector(`.fy-spinner__p${n}`) as SVGElement);
      // CSS animations only (a CSS transition is not the mark's motion).
      const owned = document.getAnimations().filter(animation => {
        const element = (animation.effect as KeyframeEffect).target as Element;
        return animation instanceof CSSAnimation && (element === svg || svg.contains(element));
      });
      const label = (element: Element): string =>
        element === svg ? 'mark' : `p${parts.indexOf(element as SVGElement) + 1}`;
      const active = owned.map(animation => {
        const timing = animation.effect?.getTiming();
        return {
          target: label((animation.effect as KeyframeEffect).target as Element),
          name: (animation as Animation & { animationName?: string }).animationName ?? 'none',
          state: animation.playState,
          delay: Math.round(Number(timing?.delay ?? -1) * 1_000) / 1_000,
          duration: Number(timing?.duration ?? -1),
          iterations: String(timing?.iterations ?? 'none'),
          easing: String(timing?.easing ?? ''),
        };
      });
      const matrix = (transform: string): number[] => {
        if (transform === 'none') return [1, 0, 0, 1, 0, 0];
        const m = /matrix\(([^)]+)\)/u.exec(transform);
        return (m?.[1] ?? '1,0,0,1,0,0').split(',').map(Number);
      };
      const angle: number[] = [];
      const markOpacity: number[] = [];
      const opacity: Record<string, number[]> = { p1: [], p2: [], p3: [], p4: [] };
      const xf: Record<string, number[][]> = { p1: [], p2: [], p3: [], p4: [] };
      const box: Record<string, number[]> = {};
      for (const [slot, time] of (sampleAt as readonly number[]).entries()) {
        for (const animation of owned) {
          animation.pause();
          animation.currentTime = time;
        }
        const [a = 1, b = 0] = matrix(getComputedStyle(svg).transform);
        angle.push(((((Math.atan2(b, a) * 180) / Math.PI) % 360) + 360) % 360);
        markOpacity.push(Number.parseFloat(getComputedStyle(svg).opacity));
        for (const [index, part] of parts.entries()) {
          const name = `p${index + 1}`;
          const style = getComputedStyle(part);
          opacity[name]?.push(Number.parseFloat(style.opacity));
          const m = matrix(style.transform);
          xf[name]?.push([m[0] ?? 1, m[3] ?? 1, m[4] ?? 0, m[5] ?? 0]);
          if (slot === 0) {
            const geometry = style as unknown as Record<string, string>;
            box[name] = [geometry.x, geometry.y, geometry.width, geometry.height].map(v =>
              Number.parseFloat(v as string),
            );
          }
        }
      }
      for (const animation of owned) animation.play();
      const display = parts.map(part => getComputedStyle(part).display);
      injected?.remove();
      return { active, angle, markOpacity, opacity, xf, display, box };
    },
    [selector, times, disable, KILL_ANIMATIONS] as const,
  );

/** The progress of a CSS `cubic-bezier(x1, y1, x2, y2)` at time fraction `t`, solved by bisection on x. */
export const bezier = (x1: number, y1: number, x2: number, y2: number, t: number): number => {
  const along = (s: number, a: number, b: number): number =>
    3 * (1 - s) ** 2 * s * a + 3 * (1 - s) * s * s * b + s ** 3;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 60; i += 1) {
    const mid = (low + high) / 2;
    if (along(mid, x1, x2) < t) low = mid;
    else high = mid;
  }
  return along((low + high) / 2, y1, y2);
};

export const SPINNER = '[data-probe="spinner"] svg';

/** The mark's own markup, read off the page (it never changes per style). */
export const spinnerMarkup = (page: Page): Promise<string> =>
  page.evaluate(selector => (document.querySelector(selector) as Element).outerHTML, SPINNER);

/* ------------------------------------------------------------------------------------------------------------------------
   PAINT: what a screenshot of the page's corner holds
   ------------------------------------------------------------------------------------------------------------------------ */

export interface Painted {
  distinct: number;
  spanHL: number;
  spanGround: number;
  spanColumn: number;
  distinctRows: number;
  latticeCells: number;
  emptyCell: boolean;
  columns: number[];
  changes: number;
  maxJump: number;
  onLine: number[];
  offLine: number[];
  centres: number[];
  step: number;
}

/**
 * With the specimen's own opaque page cover taken off and every glyph hidden, the `size` x `size` corner of the page is read
 * pixel by pixel (CSS pixels, whatever the device scale). Every kit reads the numbers its own check needs; the reader computes
 * all of them the way the files it replaces did.
 */
export async function paintedCorner(page: Page, size: number): Promise<Painted> {
  await addCss(
    page,
    '[data-specimen] { background: transparent !important; } [data-specimen] * { visibility: hidden !important; }',
  );
  const png = (
    await page.screenshot({ clip: { x: 0, y: 0, width: size, height: size }, scale: 'css', type: 'png' })
  ).toString('base64');
  return await page.evaluate(
    async ([data, window]) => {
      const bitmap = await createImageBitmap(
        new Blob([Uint8Array.from(atob(data as string), c => c.charCodeAt(0))], { type: 'image/png' }),
      );
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const g = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
      g.drawImage(bitmap, 0, 0);
      const w = bitmap.width;
      const d = g.getImageData(0, 0, w, bitmap.height).data;
      const size = window as number;
      const lum = (x: number, y: number): number =>
        (d[(y * w + x) * 4] ?? 0) + (d[(y * w + x) * 4 + 1] ?? 0) + (d[(y * w + x) * 4 + 2] ?? 0);
      const counts = new Map<number, number>();
      let low = Number.POSITIVE_INFINITY;
      let high = 0;
      for (let y = 0; y < size; y += 1)
        for (let x = 0; x < size; x += 1) {
          const v = lum(x, y);
          counts.set(v, (counts.get(v) ?? 0) + 1);
          low = Math.min(low, v);
          high = Math.max(high, v);
        }
      // The ground is the most common level; ink is any pixel that is not the ground.
      let ground = 0;
      let most = 0;
      for (const [level, n] of counts)
        if (n > most) {
          most = n;
          ground = level;
        }
      let spanGround = 0;
      for (const level of counts.keys()) spanGround = Math.max(spanGround, Math.abs(level - ground));
      const ink = (x: number, y: number): boolean => lum(x, y) !== ground;
      // A coarse lattice: every 8x8 cell holds the same ink.
      const cells = new Set<string>();
      let emptyCell = false;
      for (let cy = 0; cy + 8 <= size; cy += 8)
        for (let cx = 0; cx + 8 <= size; cx += 8) {
          let key = '';
          for (let y = 0; y < 8; y += 1) for (let x = 0; x < 8; x += 1) key += ink(cx + x, cy + y) ? '1' : '0';
          if (!key.includes('1')) emptyCell = true;
          cells.add(key);
        }
      // A vertical rule is a column that is ink on most of its rows.
      const columns: number[] = [];
      for (let x = 0; x < size; x += 1) {
        let n = 0;
        for (let y = 0; y < size; y += 1) if (ink(x, y)) n += 1;
        if (n >= 80) columns.push(x);
      }
      // Rows that differ from the row above (a horizontal line is two changes).
      let changes = 0;
      let previous = -1;
      for (let y = 0; y < size; y += 1) {
        let rowSum = 0;
        for (let x = 0; x < size; x += 1) rowSum += lum(x, y);
        if (previous !== -1 && rowSum !== previous) changes += 1;
        previous = rowSum;
      }
      // One column down the page, clear of a vertical rule: the lines of Mission and HUD.
      const rows = Array.from({ length: size }, (_, y) => lum(16, y));
      const columnGround = Math.min(...rows);
      const columnLine = Math.max(...rows);
      // A pinstripe every 4px: rows 0, 4, 8 share a level that rows 2, 6 do not.
      const stripe = Array.from({ length: 24 }, (_, row) => lum(50, row));
      const onLine = new Set(stripe.filter((_, row) => row % 4 === 0));
      const offLine = new Set(stripe.filter((_, row) => row % 4 === 2));
      // The largest jump between two neighbouring pixels, along one row and down one column (a dither is a few units; a stripe or grain tens).
      const jump = (values: readonly number[]): number =>
        Math.max(0, ...values.slice(1).map((value, i) => Math.abs(value - (values[i] as number))));
      const maxJump = Math.max(
        jump(Array.from({ length: size }, (_, x) => lum(x, 50))),
        jump(Array.from({ length: size }, (_, y) => lum(50, y))),
      );
      const centres = [10, 30, 50, 70, 90].map(c => lum(c, c));
      return {
        distinct: counts.size,
        spanHL: high - low,
        spanGround,
        spanColumn: Math.abs(columnLine - columnGround),
        distinctRows: new Set(rows).size,
        latticeCells: cells.size,
        emptyCell,
        columns,
        changes,
        maxJump,
        onLine: [...onLine],
        offLine: [...offLine],
        centres,
        step: Math.abs((centres[0] ?? 0) - lum(0, 0)),
      };
    },
    [png, size] as const,
  );
}

/* ------------------------------------------------------------------------------------------------------------------------
   SWATCHES: a style's own preview, placed on a page of another style
   ------------------------------------------------------------------------------------------------------------------------ */

export interface Swatch {
  readonly style: string;
  readonly palette: string;
  readonly mode: Mode;
  readonly html: string;
  readonly css?: string;
  readonly id?: string;
}

/** Mounts a `[data-swatch]` holder in the body (taken away by the next `look()`); returns its selector. */
export async function mountSwatch(page: Page, swatch: Swatch): Promise<string> {
  const id = swatch.id ?? `swatch-${swatch.style}`;
  await page.evaluate(
    ([style, palette, mode, html, css, holderId]) => {
      const holder = document.createElement('div');
      holder.id = holderId as string;
      holder.setAttribute('data-kit-test', '');
      holder.setAttribute('data-swatch', '');
      holder.setAttribute('data-style', style as string);
      holder.setAttribute('data-palette', palette as string);
      holder.setAttribute('data-mode', mode as string);
      if (css !== '') holder.style.cssText = css as string;
      holder.innerHTML = html as string;
      document.body.append(holder);
    },
    [swatch.style, swatch.palette, swatch.mode, swatch.html, swatch.css ?? '', id] as const,
  );
  return `#${id}`;
}

/** Mounts markup that is NOT a swatch (the reference a swatch is compared with). */
export async function mountPlain(page: Page, html: string, id: string): Promise<string> {
  await page.evaluate(
    ([markup, holderId]) => {
      const holder = document.createElement('div');
      holder.id = holderId as string;
      holder.setAttribute('data-kit-test', '');
      holder.innerHTML = markup as string;
      document.body.append(holder);
    },
    [html, id] as const,
  );
  return `#${id}`;
}

export interface ControlSet {
  readonly name: string;
  readonly html: string;
  /** The attribute that names a probe. */
  readonly attr: string;
  /** Each key is the CSS properties read for it, joined by a space. */
  readonly props: Readonly<Record<string, readonly string[]>>;
  /** Pseudo-element readings: [key, selector of the owner, pseudo, properties]. */
  readonly pseudo?: readonly (readonly [string, string, string, readonly string[]])[];
}
export type Controls = Record<string, Record<string, string>>;

/** Every probe of a control set inside `scope`, as the computed values the set names. */
export const readControlSet = (page: Page, scope: string, set: ControlSet): Promise<Controls> =>
  page.evaluate(
    ([where, attr, props, pseudo]) => {
      const out: Controls = {};
      const read = (style: CSSStyleDeclaration, names: readonly string[]): string =>
        names.map(name => (style as unknown as Record<string, string>)[name]).join(' ');
      for (const el of document.querySelectorAll(`${where as string} [${attr as string}]`)) {
        const style = getComputedStyle(el);
        out[el.getAttribute(attr as string) as string] = Object.fromEntries(
          Object.entries(props as Record<string, readonly string[]>).map(([key, names]) => [key, read(style, names)]),
        );
      }
      for (const [key, owner, pseudoName, names] of pseudo as readonly (readonly [
        string,
        string,
        string,
        readonly string[],
      ])[]) {
        const el = document.querySelector(`${where as string} ${owner}`) as Element;
        out[key] = { _: read(getComputedStyle(el, pseudoName), names) };
      }
      return out;
    },
    [scope, set.attr, set.props, set.pseudo ?? []] as const,
  );

/** Every prop that differs between two reads of the same set, named. */
export const differing = (a: Controls, b: Controls): string[] =>
  Object.keys(a).flatMap(name =>
    Object.keys(a[name] ?? {})
      .filter(prop => a[name]?.[prop] !== b[name]?.[prop])
      .map(prop => `${name}.${prop}: ${a[name]?.[prop]} <> ${b[name]?.[prop]}`),
  );

/* ------------------------------------------------------------------------------------------------------------------------
   FILLED CONTROLS and RINGS
   ------------------------------------------------------------------------------------------------------------------------ */

const FILLED_HOLDER = `<div data-filled-fix style="padding:16px;display:flex;gap:16px;align-items:center">
  <button class="fy-composer-send" data-fix="send" type="button">Send</button>
  <button class="fy-composer-send" data-fix="busy" data-sending type="button">__SPINNER__</button>
  <nav class="fy-settings-nav" style="width:200px"><a aria-current="page" class="fy-tab fy-tab--active" data-fix="nav" href="#fix-current">Selected</a></nav>
</div>`;

const FILLED_READ = `((scope) => {
  const tools = window.__colour;
  const holder = scope.querySelector('[data-filled-fix]');
  const sel = (n) => holder.querySelector('[data-fix="' + n + '"]');
  const ringOf = (el) => {
    el.focus();
    const c = getComputedStyle(el);
    const fill = tools.backdrop(el);
    const ring = tools.rgba(c.outlineColor);
    const composed = tools.over(ring, [...fill, 1]);
    return {
      focusVisible: el.matches(':focus-visible'),
      style: c.outlineStyle, width: parseFloat(c.outlineWidth), offset: parseFloat(c.outlineOffset),
      ringColour: c.outlineColor, fillColour: 'rgb(' + fill.map(Math.round).join(',') + ')',
      ratio: tools.ratio(composed, fill),
      background: c.backgroundColor, shadow: c.boxShadow,
    };
  };
  const send = ringOf(sel('send'));
  const nav = ringOf(sel('nav'));
  sel('nav').blur(); sel('send').blur();
  const busyButton = sel('busy');
  const fill = tools.backdrop(busyButton);
  const marks = [...busyButton.querySelectorAll('[class*="fy-spinner__p"]')]
    .filter(el => getComputedStyle(el).display !== 'none')
    .map(el => {
      const c = getComputedStyle(el);
      const paint = c.fill !== 'none' && tools.rgba(c.fill)[3] > 0 ? c.fill : c.stroke;
      return { part: el.getAttribute('class'), paint, ratio: tools.ratio(tools.over(tools.rgba(paint), [...fill, 1]), fill) };
    });
  return { send, nav, busy: { fill: 'rgb(' + fill.map(Math.round).join(',') + ')', marks } };
})`;

export interface Stop {
  ratio: number;
  focusVisible: boolean;
  offset: number;
  width: number;
  [field: string]: unknown;
}
export interface FilledRead {
  send: Stop;
  nav: Stop;
  busy: { fill: string; marks: { part: string; paint: string; ratio: number }[] };
}

/**
 * Mounts the REAL composer Send, a busy Send and the REAL selected Settings link into `scope` (the body, or a swatch), focuses
 * them with a real key press (so `:focus-visible` is what draws) and reads the ring of each and the busy mark's paint.
 */
export async function readFilled(page: Page, scope: string): Promise<FilledRead> {
  const spinner = (await spinnerMarkup(page)).replace('class="fy-spinner', 'class="fy-spinner fy-spinner--on-accent');
  await page.evaluate(
    ([where, template, mark]) => {
      const parent = document.querySelector(where as string) as Element;
      const holder = document.createElement('div');
      holder.setAttribute('data-kit-test', '');
      holder.innerHTML = (template as string).replace('__SPINNER__', mark as string);
      parent.append(holder);
    },
    [scope, FILLED_HOLDER, spinner] as const,
  );
  await page.keyboard.press('Tab');
  return (await page.evaluate(`${FILLED_READ}(document.querySelector(${JSON.stringify(scope)}))`)) as FilledRead;
}

/** A Studio swatch in the body, ready to receive `readFilled(page, '#swatch-fix')`. */
export const mountFixSwatch = (page: Page, palette: string, mode: Mode): Promise<string> =>
  mountSwatch(page, {
    style: 'studio',
    palette,
    mode,
    html: '',
    css: 'background:var(--bg);color:var(--fg)',
    id: 'swatch-fix',
  });

const RING_CONTROLS = `
  <button class="kt-btn" data-ring="btn">Outline</button>
  <button class="kt-btn" data-variant="primary" data-ring="primary">Primary</button>
  <button class="kt-btn" data-variant="ghost" data-ring="ghost">Ghost</button>
  <input class="kt-input" data-ring="input">
  <textarea class="kt-input" data-ring="textarea"></textarea>
  <label class="fy-cc__card" data-ring="card"><input class="sr-only" type="radio" name="r1" data-ring-focus><span class="fy-cc__title">Card</span></label>
  <label class="fy-cc__card" data-selected="true" data-ring="card-selected"><input class="sr-only" type="radio" name="r2" checked data-ring-focus><span class="fy-cc__title">Card</span></label>
  <label class="fy-cc__card" data-ring="style-card"><input class="sr-only" type="radio" name="r3" data-ring-focus><span class="fy-ap-mini"><span class="fy-ap-mini__top"><b class="fy-ap-mini__type">Ag</b></span><span class="fy-ap-mini__bottom"><i class="fy-ap-mini__button"></i><i class="fy-ap-mini__card"></i></span></span><span class="fy-cc__title">Style</span></label>
  <label class="fy-cc__card" data-selected="true" data-ring="style-card-selected"><input class="sr-only" type="radio" name="r4" checked data-ring-focus><span class="fy-ap-mini"><span class="fy-ap-mini__top"><b class="fy-ap-mini__type">Ag</b></span><span class="fy-ap-mini__bottom"><i class="fy-ap-mini__button"></i><i class="fy-ap-mini__card"></i></span></span><span class="fy-cc__title">Style</span></label>
  <label class="fy-ap-chip" data-ring="chip"><input class="sr-only" type="radio" name="r5" data-ring-focus><span class="fy-ap-chip__name">Magenta</span></label>
  <label class="fy-ap-chip" data-selected="true" data-ring="chip-selected"><input class="sr-only" type="radio" name="r6" checked data-ring-focus><span class="fy-ap-chip__name">Magenta</span></label>
  <button class="kt-tab" aria-selected="true" data-ring="tab">Tab</button>
  <button class="fy-composer-send" data-ring="send">Send</button>
  <nav class="fy-settings-nav"><a class="fy-tab fy-tab--active" aria-current="page" href="#x" data-ring="nav">Active</a></nav>
  <div data-neo-segmented data-ring="segmented"><label><input type="radio" name="s" data-ring-focus><span>One</span></label></div>`;

export interface RingRow {
  id: string;
  visible: boolean;
  reach: number;
  clipped: boolean;
  ratio: number;
}

/** Every control a kit restyles, keyboard-focused inside a TIGHT clipping box (overflow hidden, no padding): where does its ring reach? */
export async function readClippedRings(page: Page): Promise<RingRow[]> {
  await page.evaluate(markup => {
    const clip = document.createElement('div');
    clip.id = 'ring-clip';
    clip.setAttribute('data-kit-test', '');
    clip.style.cssText = 'overflow:hidden;width:max-content;padding:0;display:flex;flex-direction:column;gap:0';
    clip.innerHTML = markup;
    document.body.prepend(clip);
  }, RING_CONTROLS);
  await page.keyboard.press('Tab');
  return await page.evaluate(() => {
    const out: RingRow[] = [];
    const tools = (window as unknown as { __colour: import('./browser/index.ts').ColourTools }).__colour;
    for (const holder of Array.from(document.querySelectorAll<HTMLElement>('#ring-clip [data-ring]'))) {
      const focusable = (holder.querySelector('[data-ring-focus]') ?? holder) as HTMLElement;
      focusable.focus({ focusVisible: true } as FocusOptions);
      const css = getComputedStyle(holder.matches(':has(:focus-visible)') && holder !== focusable ? holder : focusable);
      const own = getComputedStyle(focusable);
      const drawn = css.outlineStyle !== 'none' ? css : own;
      const spread = (shadow: string): number => {
        let reach = 0;
        for (const piece of shadow.split(/,(?![^(]*\))/u)) {
          if (/inset/u.test(piece)) continue;
          const lengths = (piece.match(/-?\d*\.?\d+px/gu) ?? []).map(Number.parseFloat);
          reach = Math.max(reach, lengths[3] ?? 0);
        }
        return reach;
      };
      // The ring's outward reach beyond the border box: outline offset + width (when drawn), and any outset shadow spread that FOCUS adds.
      const outline =
        drawn.outlineStyle === 'none'
          ? 0
          : Number.parseFloat(drawn.outlineOffset) + Number.parseFloat(drawn.outlineWidth);
      const reach = Math.max(0, outline, spread(drawn.boxShadow) > 0 ? spread(drawn.boxShadow) : 0);
      const clipBox = (document.querySelector('#ring-clip') as HTMLElement).getBoundingClientRect();
      const box = holder.getBoundingClientRect();
      const clipped =
        box.left - reach < clipBox.left - 0.5 ||
        box.right + reach > clipBox.right + 0.5 ||
        box.top - reach < clipBox.top - 0.5 ||
        box.bottom + reach > clipBox.bottom + 0.5;
      const fill = tools.backdrop(holder);
      const ring = tools.rgba(drawn.outlineColor);
      out.push({
        id: holder.dataset.ring as string,
        visible: focusable.matches(':focus-visible'),
        reach,
        clipped,
        ratio: tools.ratio(tools.over(ring, [...fill, 1]), fill),
      });
    }
    return out;
  });
}

export const SEGMENTED = `<div data-neo-segmented role="radiogroup" aria-label="Colour mode" style="display:inline-flex">
  <label data-own><input class="sr-only" type="radio" name="cm" checked><span>Dark</span></label>
  <label><input class="sr-only" type="radio" name="cm"><span>Light</span></label></div>`;
export const CHOSEN_CARD = `<label class="fy-cc__card" data-selected="true" data-own style="display:flex;width:160px"><input class="sr-only" type="radio" name="sc" checked><span class="fy-ap-mini"><span class="fy-ap-mini__top"><b class="fy-ap-mini__type">Ag</b></span><span class="fy-ap-mini__bottom"><i class="fy-ap-mini__button"></i><i class="fy-ap-mini__card"></i></span></span><span class="fy-cc__title">Style</span></label>`;
export const PLAIN_CARD = CHOSEN_CARD.replace(' data-selected="true"', '').replace(' checked', '');

export interface PaintedRing {
  visible: boolean;
  width: number;
  offset: number;
  rule: number;
  inside: number;
  outside: number;
  ring: string;
  gap: number;
}

/** A control focused by a real key press, and the pixels ON its ring, just inside it and just outside it, read off a real screenshot row. */
export async function paintedRing(page: Page, markup: string): Promise<PaintedRing> {
  await page.evaluate(m => {
    document.getElementById('paint-ring')?.remove();
    const holder = document.createElement('div');
    holder.id = 'paint-ring';
    holder.setAttribute('data-kit-test', '');
    holder.style.cssText = 'position:absolute;left:24px;top:24px;padding:24px;background:var(--surface);z-index:9';
    holder.innerHTML = m;
    document.body.append(holder);
  }, markup);
  await page.keyboard.press('Tab');
  const geometry = await page.evaluate(() => {
    const owner = document.querySelector('#paint-ring [data-own]') as HTMLElement;
    (owner.querySelector('input') as HTMLElement).focus({ focusVisible: true } as FocusOptions);
    const css = getComputedStyle(owner);
    const box = owner.getBoundingClientRect();
    return {
      visible: (owner.querySelector('input') as HTMLElement).matches(':focus-visible'),
      width: Number.parseFloat(css.outlineWidth),
      offset: Number.parseFloat(css.outlineOffset),
      rule: Number.parseFloat(css.borderLeftWidth),
      x: box.left + window.scrollX,
      y: box.top + window.scrollY + box.height / 2,
    };
  });
  expect(Math.abs(geometry.x - Math.round(geometry.x)), 'the control sits on a whole pixel').toBeLessThan(0.05);
  const left = Math.round(geometry.x) - 4;
  const png = (
    await page.screenshot({
      clip: { x: left, y: Math.floor(geometry.y), width: 24, height: 1 },
      fullPage: true,
      scale: 'css',
      type: 'png',
    })
  ).toString('base64');
  const read = await page.evaluate(
    async ([data, inner, width]) => {
      const bitmap = await createImageBitmap(
        new Blob([Uint8Array.from(atob(data as string), c => c.charCodeAt(0))], { type: 'image/png' }),
      );
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const g = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
      g.drawImage(bitmap, 0, 0);
      const d = g.getImageData(0, 0, bitmap.width, 1).data;
      // Depth `n` px inside the border box is the pixel at 4 + n.
      const pixel = (depth: number): number[] => {
        const i = (4 + Math.floor(depth)) * 4;
        return [d[i] ?? 0, d[i + 1] ?? 0, d[i + 2] ?? 0];
      };
      const tools = (window as unknown as { __colour: import('./browser/index.ts').ColourTools }).__colour;
      const ring = pixel((inner as number) - (width as number) / 2);
      const near = pixel(inner as number);
      const far = pixel((inner as number) - (width as number) - 1);
      return { ring: `rgb(${ring.join(',')})`, inside: tools.ratio(ring, near), outside: tools.ratio(ring, far) };
    },
    [png, -geometry.offset, geometry.width] as const,
  );
  return { ...geometry, ...read, gap: -geometry.offset - geometry.width - geometry.rule };
}
