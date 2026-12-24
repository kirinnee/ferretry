import { renderContrastPairs } from './render-contract.ts';
import type { ThemeToken } from './tokens.ts';

/**
 * A THEME CAN NOT MAKE WHAT MUST BE SEEN UNREADABLE. A theme file sets colours, and its schema checks only their FORM
 * (`layouts/contract/wire.ts`), so `fg` and `bg` of the same colour passed and every dialog, code and error went with them.
 * This holds a theme to the contrast the palettes promise, where it is APPLIED, and the promise is read from the one list
 * that makes it (`renderContrastPairs`, `theme/render-contract.ts`), not from a second list kept here: every text pair of
 * that list that a theme colour touches, and the few the app promises that the list has no word for (the top bar, a bubble,
 * the focus ring). A pair below its floor loses the theme's colours in it, so the palette's own pair shows.
 *
 * What cannot be MEASURED is left out too (a value the page cannot read as one solid colour, `currentColor`, a page with no
 * canvas), and a size has a lowest AND a highest bound: a theme must not hide a thing by making it tiny, or by making it
 * fill the screen.
 */

/** Text on its ground, and the shape of a theme-only pair: `over` is what a see-through ground is drawn on. */
interface Pair {
  readonly ink: string;
  readonly ground: string;
  readonly floor: number;
  readonly over?: string;
}

/** The pairs the app promises that the render contract has no word for. A ring is a mark: 3:1. */
const APP_PAIRS: readonly Pair[] = [
  { ink: 'chrome-fg', ground: 'bar-bg', over: 'bg', floor: 4.5 },
  { ink: 'bubble-fg', ground: 'bubble-bg', floor: 4.5 },
  { ink: 'focus-color', ground: 'bg', floor: 3 },
  { ink: 'focus-color', ground: 'card-bg', floor: 3 },
];

/** The render contract's text pairs, then the app's own. Its `surface` ground is the theme's `card-bg` (see `themeName`). */
const PAIRS: readonly Pair[] = [
  ...renderContrastPairs(false)
    .filter(pair => pair.kind === 'text')
    .map(({ ink, ground, floor }) => ({ ink, ground, floor })),
  ...APP_PAIRS,
];

/** The theme token that paints a name of a pair: the contract's `surface` is the theme's `card-bg`. */
const themeName = (name: string): string => (name === 'surface' ? 'card-bg' : name);

/** The lowest and highest size (in px) a theme may give a type size, a control, a corner, a stroke or a gap. */
const SIZE_BOUNDS_PX: Readonly<Partial<Record<ThemeToken, readonly [lowest: number, highest: number]>>> = {
  'text-2xs': [10, 32],
  'text-xs': [10, 32],
  'text-sm': [10, 40],
  'text-base': [10, 40],
  'text-md': [10, 48],
  'text-lg': [10, 64],
  'text-display': [10, 128],
  'control-h': [24, 96],
  'control-h-sm': [24, 96],
  'card-radius': [0, 64],
  'bubble-radius': [0, 64],
  'border-width': [0, 8],
  'flow-1': [0, 96],
  'flow-2': [0, 96],
  'flow-3': [0, 96],
  'flow-4': [0, 96],
  'flow-5': [0, 96],
};

/** A length in px (rem and em at 16 px, % of 16 px), or `undefined` for what cannot be measured (a bare non-zero number). */
const lengthInPx = (value: string): number | undefined => {
  const parsed = /^(-?\d+(?:\.\d+)?)(px|rem|em|%)?$/u.exec(value.trim());
  if (parsed === null) return undefined;
  const amount = Number(parsed[1]);
  switch (parsed[2]) {
    case 'px':
      return amount;
    case 'rem':
    case 'em':
      return amount * 16;
    case '%':
      return amount * 0.16;
    default:
      return amount === 0 ? 0 : undefined;
  }
};

/** The sizes of `set` outside their bounds, or that cannot be measured: the text they would hide, or the page they would fill. */
export function outOfBoundsTokens(set: Readonly<Partial<Record<ThemeToken, string>>>): ReadonlySet<ThemeToken> {
  const bad = new Set<ThemeToken>();
  for (const [token, [lowest, highest]] of Object.entries(SIZE_BOUNDS_PX) as [
    ThemeToken,
    readonly [number, number],
  ][]) {
    const value = set[token];
    if (value === undefined) continue;
    const px = lengthInPx(value);
    if (px === undefined || px < lowest || px > highest) bad.add(token);
  }
  return bad;
}

export type Rgb = readonly [number, number, number];

/** How a CSS colour becomes red, green and blue (0 to 255) once drawn over `over` (when given), or `undefined` when it is not one solid colour. */
type ToRgb = (css: string, over?: string) => Rgb | undefined;

/** What the guard needs from the page: the value a token has on it right now (the theme's own, once written), and the way to read a colour. */
export interface Readability {
  readonly normal: (token: string) => string | undefined;
  readonly toRgb: ToRgb;
}

const channel = (value: number): number => {
  const unit = value / 255;
  return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
};
const luminance = ([r, g, b]: Rgb): number => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);

export function contrastBetween(a: Rgb, b: Rgb): number {
  const [la, lb] = [luminance(a), luminance(b)];
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * The colours of `written` (the theme's own values that are on the page right now) that must come off: each pair that falls
 * below its floor, or that cannot be measured, loses the theme's colours in it. `normal` reads the page AS IT IS, theme
 * included, so a colour that follows another (a bubble's text follows `fg`, a panel's ground follows `surface`) is judged as
 * it will really be drawn. The caller takes the colours off, writes again and asks again, until nothing is left to drop.
 */
export function unreadableTokens(
  written: Readonly<Partial<Record<ThemeToken, string>>>,
  { normal, toRgb }: Readability,
): ReadonlySet<ThemeToken> {
  const dropped = new Set<ThemeToken>();
  const rgbOf = (name: string, over?: string): Rgb | undefined => {
    const css = normal(themeName(name));
    // `currentColor` is the colour it is drawn on: never a value to judge.
    return css === undefined || /^currentcolor$/iu.test(css) ? undefined : toRgb(css, over);
  };
  for (const { ink, ground, floor, over } of PAIRS) {
    const mine = [ink, ground, ...(over === undefined ? [] : [over])]
      .map(name => themeName(name) as ThemeToken)
      .filter(token => written[token] !== undefined);
    if (mine.length === 0) continue;
    const [inkRgb, groundRgb] = [rgbOf(ink), rgbOf(ground, over === undefined ? undefined : normal(over))];
    if (inkRgb !== undefined && groundRgb !== undefined && contrastBetween(inkRgb, groundRgb) >= floor) continue;
    for (const token of mine) dropped.add(token);
  }
  return dropped;
}

/** The page's reader: the root's computed palette values and a canvas that turns any CSS colour into one solid RGB. */
export function pageReadability(root: HTMLElement): Readability | undefined {
  // A page without a canvas (a test document, an old engine) cannot judge a colour: the caller leaves the theme's colours out.
  const doc = root.ownerDocument as Document | undefined;
  const view = doc?.defaultView;
  const context = (() => {
    try {
      return doc?.createElement('canvas').getContext('2d', { willReadFrequently: true }) ?? null;
    } catch {
      return null;
    }
  })();
  if (view === undefined || view === null || context === null || typeof context.getImageData !== 'function')
    return undefined;
  const toRgb: ToRgb = (css, over) => {
    // A colour the canvas does not understand leaves its previous value, so it is tried over two different ones.
    const read = (before: string): string => {
      context.fillStyle = before;
      context.fillStyle = css;
      return String(context.fillStyle);
    };
    if (read('#000000') !== read('#ffffff')) return undefined;
    context.clearRect(0, 0, 1, 1);
    if (over !== undefined) {
      // A see-through ground is judged on what it is drawn on, which must itself be one solid colour.
      context.fillStyle = '#000000';
      context.fillStyle = over;
      context.fillRect(0, 0, 1, 1);
      if (context.getImageData(0, 0, 1, 1).data[3] !== 255) return undefined;
    }
    context.fillStyle = '#000000';
    context.fillStyle = css;
    context.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
    return a === 255 && r !== undefined && g !== undefined && b !== undefined ? [r, g, b] : undefined;
  };
  return {
    toRgb,
    normal: token => {
      const value = view.getComputedStyle(root).getPropertyValue(`--${token}`).trim();
      return value === '' ? undefined : value;
    },
  };
}
