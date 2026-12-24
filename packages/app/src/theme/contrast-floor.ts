import type { ThemeToken } from './tokens.ts';

/**
 * A THEME CAN NOT MAKE TEXT UNREADABLE WHERE SOMEONE IS ASKED SOMETHING. A theme file sets colours, and its schema checks only their
 * FORM (`layouts/contract/wire.ts`), so `fg` and `bg` of the same colour passed and every dialog, code and error went with them.
 * The palettes already promise 4.5:1 for text on its ground (`theme/render-contract.ts`, `TEXT`); this holds a theme to the same
 * number where it is APPLIED: a text/ground pair below it takes the palette's own colours for both. Text can also be hidden by SIZE
 * (`text-base: 0`) and a button by a zero height (`control-h: 0`): a size under its floor is dropped the same way.
 */

/** The floor: the same 4.5:1 `render-contract.ts` promises for body text in every shipped palette and mode. */
export const READABLE = 4.5;

/** Text and the ground it stands on, for the places an approval, a code, a sign-in, a held change and an error are drawn. */
const READABLE_PAIRS: readonly (readonly [ink: ThemeToken, ground: ThemeToken])[] = [
  ['fg', 'bg'],
  ['fg', 'card-bg'],
  ['fg-soft', 'bg'],
  ['accent-fg', 'accent'],
  ['err', 'err-bg'],
];

/** The smallest size (in px) a theme may give a type size or a control's height; the stock values are 10 px and up, 32 px and up. */
const SIZE_FLOORS_PX: Readonly<Partial<Record<ThemeToken, number>>> = {
  'text-2xs': 10,
  'text-xs': 10,
  'text-sm': 10,
  'text-base': 10,
  'text-md': 10,
  'text-lg': 10,
  'text-display': 10,
  'control-h': 24,
  'control-h-sm': 24,
};

/** A length in px (rem and em at 16 px, % of 16 px), or `undefined` for what a browser would ignore anyway (a bare non-zero number). */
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

/** The sizes of `set` under their floor: the text they would hide, or the button they would flatten. */
export function tooSmallTokens(set: Readonly<Partial<Record<ThemeToken, string>>>): ReadonlySet<ThemeToken> {
  const small = new Set<ThemeToken>();
  for (const [token, floor] of Object.entries(SIZE_FLOORS_PX) as [ThemeToken, number][]) {
    const value = set[token];
    const px = value === undefined ? undefined : lengthInPx(value);
    if (px !== undefined && px < floor) small.add(token);
  }
  return small;
}

export type Rgb = readonly [number, number, number];

/** How a CSS colour becomes red, green and blue (0 to 255), or `undefined` when it is not one solid colour. */
type ToRgb = (css: string) => Rgb | undefined;

/** What the guard needs from the page: the palette's own value of a token, and the way to read a colour. */
export interface Readability {
  readonly normal: (token: ThemeToken) => string | undefined;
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
 * The tokens of `set` (a theme's own values, by token) that must not be applied: each pair that falls below {@link READABLE}
 * loses the tokens the theme set in it, so the palette's pair shows. A value the theme set that cannot be read as one solid colour
 * is not trusted; a palette value that cannot be read leaves the pair alone (nothing to judge it against).
 */
export function unreadableTokens(
  set: Readonly<Partial<Record<ThemeToken, string>>>,
  { normal, toRgb }: Readability,
): ReadonlySet<ThemeToken> {
  const dropped = new Set<ThemeToken>();
  for (let again = true; again; ) {
    again = false;
    for (const [ink, ground] of READABLE_PAIRS) {
      const own = [ink, ground].filter(token => set[token] !== undefined && !dropped.has(token));
      if (own.length === 0) continue;
      const value = (token: ThemeToken): string | undefined =>
        dropped.has(token) ? normal(token) : (set[token] ?? normal(token));
      const [inkRgb, groundRgb] = [value(ink), value(ground)].map(css => (css === undefined ? undefined : toRgb(css)));
      // `currentColor` is the colour it is drawn on: never a value to judge.
      const trusted = own.every(
        token => !/^currentcolor$/iu.test(set[token] ?? '') && toRgb(set[token] ?? '') !== undefined,
      );
      if (trusted && (inkRgb === undefined || groundRgb === undefined)) continue;
      if (trusted && contrastBetween(inkRgb as Rgb, groundRgb as Rgb) >= READABLE) continue;
      for (const token of own) dropped.add(token);
      again = true;
    }
  }
  return dropped;
}

/** The page's reader: the root's computed palette values and a canvas that turns any CSS colour into one solid RGB. */
export function pageReadability(root: HTMLElement): Readability | undefined {
  // A page without a canvas (a test document, an old engine) cannot judge a colour: the theme applies as it was written.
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
  const toRgb: ToRgb = css => {
    // A colour the canvas does not understand leaves its previous value, so it is tried over two different ones.
    const read = (before: string): string => {
      context.fillStyle = before;
      context.fillStyle = css;
      return String(context.fillStyle);
    };
    if (read('#000000') !== read('#ffffff')) return undefined;
    context.clearRect(0, 0, 1, 1);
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
