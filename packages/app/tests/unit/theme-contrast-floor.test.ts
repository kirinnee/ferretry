import { describe, expect, test } from 'bun:test';
import { ThemeSchema } from '@ferretry/plugin-layouts/contract';
import {
  contrastBetween,
  outOfBoundsTokens,
  type Readability,
  type Rgb,
  unreadableTokens,
} from '../../src/theme/contrast-floor.ts';
import { applyThemeItem } from '../../src/theme/tokens.ts';

/**
 * A THEME CAN NOT HIDE WHAT MUST BE SEEN (`theme/contrast-floor.ts`): the pairs the render contract promises, and the few the app
 * promises besides, are held at the floor the palettes keep; what cannot be measured is left out; a size has a lowest and a highest bound.
 */

const hex = (css: string): Rgb | undefined =>
  /^#[0-9a-f]{6}$/u.test(css)
    ? ([1, 3, 5].map(at => Number.parseInt(css.slice(at, at + 2), 16)) as unknown as Rgb)
    : undefined;
/** A reader that knows hex colours, and an `rgba(r,g,b,a)` ground only over a solid colour (as the page's canvas does). */
const toRgb = (css: string, over?: string): Rgb | undefined => {
  const solid = hex(css);
  if (solid !== undefined) return solid;
  const parsed = /^rgba\((\d+),(\d+),(\d+),([\d.]+)\)$/u.exec(css.replaceAll(' ', ''));
  const base = over === undefined ? undefined : hex(over);
  if (parsed === null || base === undefined) return undefined;
  const alpha = Number(parsed[4]);
  return [1, 2, 3].map((at, i) =>
    Math.round(Number(parsed[at]) * alpha + (base[i] ?? 0) * (1 - alpha)),
  ) as unknown as Rgb;
};

const light: Record<string, string> = {
  fg: '#111111',
  bg: '#ffffff',
  surface: '#ffffff',
  'surface-2': '#ffffff',
  'surface-3': '#ffffff',
  'card-bg': '#ffffff',
  'fg-soft': '#555555',
  accent: '#0b57d0',
  'accent-fg': '#ffffff',
  err: '#a40000',
  'err-bg': '#ffecec',
  'code-bg': '#f5f5f5',
  'code-fg': '#2b2b2b',
  'code-sel-bg': '#e8e8f5',
  'chrome-fg': '#555555',
  'bar-bg': 'rgba(255,255,255,0.8)',
  'bubble-bg': '#f0f0f8',
  'bubble-fg': '#111111',
  'focus-color': '#0b57d0',
};
const dark: Record<string, string> = {
  ...light,
  fg: '#f0f0f0',
  bg: '#101010',
  surface: '#181818',
  'surface-2': '#202020',
  'surface-3': '#282828',
  'card-bg': '#181818',
  'fg-soft': '#c0c0c0',
  'bar-bg': 'rgba(16,16,16,0.8)',
  'chrome-fg': '#c0c0c0',
  'bubble-bg': '#202030',
  'bubble-fg': '#f0f0f0',
};
/** The page as it is READ: what the theme wrote over the palette (a bubble's text follows `fg`, as in the stylesheet). */
const reading = (palette: Record<string, string>, own: ReadonlyMap<string, string>): Readability => ({
  toRgb,
  normal: token => own.get(`--${token}`) ?? (token === 'bubble-fg' ? (own.get('--fg') ?? palette.fg) : palette[token]),
});
const dropped = (set: Record<string, string>, palette: Record<string, string> = light): string[] => {
  const own = new Map(Object.entries(set).map(([token, value]) => [`--${token}`, value]));
  return [...unreadableTokens(set as never, reading(palette, own))].sort();
};

describe('the floor', () => {
  test('is the 4.5:1 the palettes promise, and black on white is 21', () => {
    expect(contrastBetween([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 5);
  });

  test('text of the ground’s own colour is dropped together with its ground', () => {
    expect(dropped({ fg: '#202020', bg: '#202020' })).toEqual(['bg', 'fg']);
  });

  test('a theme that sets only the text is judged against the palette’s ground, at 4.5:1 exactly', () => {
    expect(dropped({ fg: '#f8f8f8' })).toEqual(['fg']);
    expect(dropped({ fg: '#777777' })).toEqual(['fg']); // 4.48:1
    expect(dropped({ fg: '#767676' })).toEqual([]); // 4.54:1
  });

  test('every place something is asked or shown is held to it: soft text, a panel, an error, a button, code, the top bar, a bubble', () => {
    expect(dropped({ 'fg-soft': '#aaaaaa' })).toEqual(['fg-soft']);
    expect(dropped({ 'card-bg': '#202020' })).toEqual(['card-bg']);
    expect(dropped({ err: '#ffeeee' })).toEqual(['err']);
    expect(dropped({ accent: '#ffffff' })).toEqual(['accent']);
    expect(dropped({ 'accent-fg': '#0b57d1' })).toEqual(['accent-fg']);
    expect(dropped({ 'code-fg': '#f0f0f0' })).toEqual(['code-fg']);
    expect(dropped({ 'chrome-fg': '#f0f0f0' })).toEqual(['chrome-fg']);
    expect(dropped({ 'bar-bg': 'rgba(0,0,0,0.9)' })).toEqual(['bar-bg']);
    expect(dropped({ 'bubble-fg': '#f0f0f0' })).toEqual(['bubble-fg']);
  });

  test('a visible focus ring stays: a ring the colour of what it is on is dropped', () => {
    expect(dropped({ 'focus-color': '#f4f4f4' })).toEqual(['focus-color']);
    expect(dropped({ 'focus-color': '#8a8a8a' })).toEqual([]); // 3.45:1
  });

  test('a readable theme is left whole', () => {
    expect(dropped({ fg: '#000000', bg: '#fafafa', accent: '#003366', 'chrome-fg': '#333333' })).toEqual([]);
  });

  test('what cannot be measured is dropped: see-through text, currentColor, a colour the page cannot read, a palette it cannot read', () => {
    expect(dropped({ fg: 'transparent' })).toEqual(['fg']);
    expect(dropped({ fg: 'currentColor' })).toEqual(['fg']);
    expect(dropped({ fg: 'oklch(0.2 0.01 250)' })).toEqual(['fg']);
    expect(dropped({ fg: '#202020' }, {})).toEqual(['fg']);
    expect(dropped({ 'bar-bg': 'rgba(0,0,0,0.5)' }, { ...light, bg: '' })).toEqual(['bar-bg']);
  });

  test('is judged against the palette in force: the same theme can pass in light and fail in dark', () => {
    expect(dropped({ fg: '#202020' }, light)).toEqual([]);
    expect(dropped({ fg: '#202020' }, dark)).toEqual(['fg']);
  });
});

describe('sizes', () => {
  test('a type size or a control far too small is dropped, whatever it is written as; the stock sizes stay', () => {
    expect(
      [
        ...outOfBoundsTokens({
          'text-base': '0',
          'text-sm': '0px',
          'text-md': '0rem',
          'text-lg': '4px',
          'control-h': '0',
        }),
      ].sort(),
    ).toEqual(['control-h', 'text-base', 'text-lg', 'text-md', 'text-sm']);
    expect([
      ...outOfBoundsTokens({
        'text-2xs': '10px',
        'text-display': '1.15rem',
        'control-h': '32px',
        'control-h-sm': '2rem',
        'text-xs': '70%',
        'flow-1': '0',
        'border-width': '1px',
      }),
    ]).toEqual([]); // 70% of 16px is 11.2px: kept
  });

  test('a size far too big is dropped as well, and so is a negative gap', () => {
    expect(
      [
        ...outOfBoundsTokens({
          'text-base': '90px',
          'control-h': '500px',
          'flow-2': '40rem',
          'flow-3': '-4px',
          'card-radius': '999px',
        }),
      ].sort(),
    ).toEqual(['card-radius', 'control-h', 'flow-2', 'flow-3', 'text-base']);
  });

  test('a size that cannot be measured is dropped (a bare non-zero number), and a colour or a font is never a size', () => {
    expect([...outOfBoundsTokens({ 'text-base': '14', fg: '#000000' } as never)]).toEqual(['text-base']);
  });
});

describe('applying a theme', () => {
  const root = (start: Record<string, string> = {}) => {
    const set = new Map<string, string>(Object.entries(start));
    return {
      set,
      style: {
        setProperty: (name: string, value: string) => void set.set(name, value),
        removeProperty: (name: string) => void set.delete(name),
      },
    };
  };
  const theme = (blocks: { light?: Record<string, string>; dark?: Record<string, string> }) =>
    ThemeSchema.parse({ id: 'mine', label: 'Mine', ...blocks });

  test('writes nothing of an unreadable pair, and everything else of the theme', () => {
    const target = root();
    applyThemeItem(
      target,
      theme({ dark: { fg: '#303030', bg: '#303030', accent: '#0b57d0' } }),
      'dark',
      reading(light, target.set),
    );
    expect(Object.fromEntries(target.set)).toEqual({ '--accent': '#0b57d0' });
  });

  test('an earlier theme is never the ground: every override is cleared before the page is read', () => {
    // A black ground left on the page by an earlier theme: white text alone must be judged on the PALETTE's white, not on it.
    const target = root({ '--bg': '#000000' });
    applyThemeItem(target, theme({ dark: { fg: '#ffffff' } }), 'dark', reading(light, target.set));
    expect(Object.fromEntries(target.set)).toEqual({});
  });

  test('bad, then good, then bad again: each leaves exactly what is readable', () => {
    const target = root();
    const reader = reading(light, target.set);
    applyThemeItem(target, theme({ dark: { fg: '#303030', bg: '#303030', 'text-base': '0' } }), 'dark', reader);
    expect(Object.fromEntries(target.set)).toEqual({});
    applyThemeItem(target, theme({ dark: { fg: '#000000' } }), 'dark', reader);
    expect(Object.fromEntries(target.set)).toEqual({ '--fg': '#000000' });
    applyThemeItem(target, theme({ dark: { fg: '#fafafa', 'bubble-bg': '#fafafa' } }), 'dark', reader);
    expect(Object.fromEntries(target.set)).toEqual({});
  });

  test('light to dark: the same theme is written on one palette and left out on the other', () => {
    const target = root();
    const both = theme({ light: { fg: '#202020' }, dark: { fg: '#202020' } });
    applyThemeItem(target, both, 'light', reading(light, target.set));
    expect(Object.fromEntries(target.set)).toEqual({ '--fg': '#202020' });
    applyThemeItem(target, both, 'dark', reading(dark, target.set));
    expect(Object.fromEntries(target.set)).toEqual({});
  });

  test('a size outside its bounds is dropped, a size inside stays', () => {
    const target = root();
    applyThemeItem(
      target,
      theme({ dark: { 'text-base': '0', 'text-sm': '12px', 'control-h': '500px' } }),
      'dark',
      reading(dark, target.set),
    );
    expect(Object.fromEntries(target.set)).toEqual({ '--text-sm': '12px' });
  });

  test('a page that cannot measure a colour writes none of the theme’s colours, only what it can bound', () => {
    const target = root();
    applyThemeItem(
      target,
      theme({ dark: { fg: '#f0f0f0', accent: '#0b57d0', 'text-sm': '12px', 'font-body': "'Inter', sans-serif" } }),
      'dark',
      undefined,
    );
    expect(Object.fromEntries(target.set)).toEqual({ '--text-sm': '12px', '--font-body': "'Inter', sans-serif" });
  });

  test('no theme clears every override', () => {
    const target = root({ '--fg': '#ffffff', '--text-sm': '1px' });
    applyThemeItem(target, undefined, 'dark', undefined);
    expect(target.set.size).toBe(0);
  });
});
