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

/**
 * The pairs the app promises that the render contract has no word for: the top bar, a bubble, the soft and strong accent
 * (the box that asks a question, a chosen row, the main button under the pointer), the faint notes, and the focus ring. 3:1 for the
 * pairs of a quiet note, a mark or the soft accent as ink (the usual paper, sepia and Solarized themes stay whole); 4.5:1 for the rest.
 * `tests/unit/theme-render-contract.test.ts` holds every shipped palette to them. A see-through ground is judged over `card-bg`
 * unless the pair says what it is drawn on.
 * @public §5.3: read by the palette test, so a palette that breaks one is named.
 */
export const APP_PAIRS = [
  { ink: 'chrome-fg', ground: 'bar-bg', over: 'bg', floor: 4.5 },
  { ink: 'bubble-fg', ground: 'bubble-bg', floor: 4.5 },
  { ink: 'accent', ground: 'accent-soft', floor: 3 },
  { ink: 'accent-strong', ground: 'accent-soft', floor: 4.5 },
  { ink: 'fg-soft', ground: 'accent-soft', floor: 4.5 },
  { ink: 'fg', ground: 'accent-soft', floor: 4.5 },
  { ink: 'accent-fg', ground: 'accent-strong', floor: 4.5 },
  { ink: 'faint', ground: 'bg', floor: 3 },
  { ink: 'faint', ground: 'card-bg', floor: 3 },
  { ink: 'focus-color', ground: 'bg', floor: 3 },
  { ink: 'focus-color', ground: 'card-bg', floor: 3 },
] as const satisfies readonly Pair[];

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

/**
 * A length in px (rem at 16 px), or `undefined` for what cannot be measured: a `%` is of the parent's width for a padding, an `em` of
 * the parent's own text size (one inside the other multiplies), and a bare non-zero number is no length. Only px, rem and 0 count.
 */
const lengthInPx = (value: string): number | undefined => {
  const parsed = /^(-?\d+(?:\.\d+)?)(px|rem)?$/u.exec(value.trim());
  if (parsed === null) return undefined;
  const amount = Number(parsed[1]);
  switch (parsed[2]) {
    case 'px':
      return amount;
    case 'rem':
      return amount * 16;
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

/** How a CSS colour becomes red, green and blue (0 to 255), drawn over `over` when it is see-through, or `undefined` when that is not one solid colour. */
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
    // The two grounds everything stands on are never judged over anything: they must be one solid colour themselves.
    const solidGround = themeName(ground) === 'bg' || themeName(ground) === 'card-bg';
    const [inkRgb, groundRgb] = [rgbOf(ink), rgbOf(ground, solidGround ? undefined : normal(over ?? 'card-bg'))];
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
    const paint = (colour: string): Uint8ClampedArray => {
      context.fillStyle = '#000000';
      context.fillStyle = colour;
      context.fillRect(0, 0, 1, 1);
      return context.getImageData(0, 0, 1, 1).data;
    };
    const solid = (data: Uint8ClampedArray): Rgb | undefined =>
      data[3] === 255 ? [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0] : undefined;
    context.clearRect(0, 0, 1, 1);
    const direct = solid(paint(css));
    if (direct !== undefined || over === undefined) return direct;
    // A see-through ground is judged on what it is drawn on, which must itself be one solid colour.
    context.clearRect(0, 0, 1, 1);
    if (solid(paint(over)) === undefined) return undefined;
    return solid(paint(css));
  };
  return {
    toRgb,
    normal: token => {
      const value = view.getComputedStyle(root).getPropertyValue(`--${token}`).trim();
      return value === '' ? undefined : value;
    },
  };
}

/** The one sentence Settings says about a theme's values that were left out: how many colours and sizes, and that they are left out. */
export function themeLeftOutSays(colours: number, sizes: number): string {
  const part = (count: number, noun: string): string | undefined =>
    count === 0 ? undefined : `${count} ${noun}${count === 1 ? '' : 's'}`;
  const what = [part(colours, 'colour'), part(sizes, 'size')].filter(each => each !== undefined).join(' and ');
  return `This theme sets ${what} that ${colours + sizes === 1 ? 'is' : 'are'} hard to read or can not be checked. ${colours + sizes === 1 ? 'It is' : 'They are'} left out.`;
}
