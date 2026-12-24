import { describe, expect, test } from 'bun:test';
import { ThemeSchema } from '@ferretry/plugin-layouts/contract';
import {
  contrastBetween,
  type Readability,
  READABLE,
  tooSmallTokens,
  unreadableTokens,
} from '../../src/theme/contrast-floor.ts';
import { applyThemeItem } from '../../src/theme/tokens.ts';

/** A THEME CAN NOT MAKE TEXT UNREADABLE (`theme/contrast-floor.ts`): a text/ground pair under 4.5:1 takes the palette's own pair. */

const hex = (css: string): readonly [number, number, number] | undefined =>
  /^#[0-9a-f]{6}$/u.test(css)
    ? ([1, 3, 5].map(at => Number.parseInt(css.slice(at, at + 2), 16)) as unknown as readonly [number, number, number])
    : undefined;
const palette: Record<string, string> = {
  fg: '#111111',
  bg: '#ffffff',
  'card-bg': '#ffffff',
  'fg-soft': '#555555',
  accent: '#0b57d0',
  'accent-fg': '#ffffff',
  err: '#a40000',
  'err-bg': '#ffecec',
};
const page: Readability = { toRgb: hex, normal: token => palette[token] };

describe('the floor', () => {
  test('is the 4.5:1 the palettes promise, and black on white is 21', () => {
    expect(READABLE).toBe(4.5);
    expect(contrastBetween([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 5);
  });

  test('text of the ground’s own colour is dropped together with its ground, and the palette shows', () => {
    expect([...unreadableTokens({ fg: '#202020', bg: '#202020' }, page)].sort()).toEqual(['bg', 'fg']);
  });

  test('a theme that sets only the text is judged against the palette’s ground', () => {
    expect([...unreadableTokens({ fg: '#f8f8f8' }, page)]).toEqual(['fg']);
    expect([...unreadableTokens({ fg: '#777777' }, page)]).toEqual(['fg']); // 4.48:1
    expect([...unreadableTokens({ fg: '#767676' }, page)]).toEqual([]); // 4.54:1
  });

  test('an error and its ground, a button and its label are held to it too', () => {
    expect([...unreadableTokens({ err: '#ffeeee' }, page)]).toEqual(['err']);
    expect([...unreadableTokens({ accent: '#ffffff' }, page)]).toEqual(['accent']);
  });

  test('a readable theme is left whole, and a value that is not one solid colour is not trusted', () => {
    expect([...unreadableTokens({ fg: '#000000', bg: '#fafafa', accent: '#003366' }, page)]).toEqual([]);
    expect([...unreadableTokens({ fg: 'transparent' }, page)]).toEqual(['fg']);
  });

  test('is judged against the palette in force: the same theme can pass in light and fail in dark, or after the palette changes', () => {
    const dark: Readability = {
      ...page,
      normal: token =>
        (({ ...palette, bg: '#101010', 'card-bg': '#181818', fg: '#f0f0f0' }) as Record<string, string>)[token],
    };
    expect([...unreadableTokens({ fg: '#202020' }, page)]).toEqual([]);
    expect([...unreadableTokens({ fg: '#202020' }, dark)]).toEqual(['fg']);
  });

  test('a palette value that cannot be read leaves the pair alone', () => {
    expect([...unreadableTokens({ fg: '#202020' }, { ...page, normal: () => undefined })]).toEqual([]);
  });
});

describe('sizes that hide text or flatten a button', () => {
  test('a type size or a control height of 0, 0px, 0rem or far under the stock one is dropped; the stock sizes stay', () => {
    expect(
      [
        ...tooSmallTokens({
          'text-base': '0',
          'text-sm': '0px',
          'text-md': '0rem',
          'text-lg': '4px',
          'control-h': '0',
        }),
      ].sort(),
    ).toEqual(['control-h', 'text-base', 'text-lg', 'text-md', 'text-sm']);
    expect([
      ...tooSmallTokens({
        'text-2xs': '10px',
        'text-display': '1.15rem',
        'control-h': '32px',
        'control-h-sm': '2rem',
        'text-xs': '70%',
      }),
    ]).toEqual([]); // 70% of 16px is 11.2px: kept
  });

  test('a bare non-zero number is ignored by a browser anyway, and a colour or a font is never a size', () => {
    expect([...tooSmallTokens({ 'text-base': '14', fg: '#000000' })]).toEqual([]);
  });

  test('currentColor is not a colour to judge', () => {
    expect([...unreadableTokens({ fg: 'currentColor' }, page)]).toEqual(['fg']);
  });
});

describe('applying a theme', () => {
  const root = () => {
    const set = new Map<string, string>();
    return {
      set,
      style: {
        setProperty: (name: string, value: string) => void set.set(name, value),
        removeProperty: (name: string) => void set.delete(name),
      },
    };
  };
  const theme = (dark: Record<string, string>) => ThemeSchema.parse({ id: 'mine', label: 'Mine', dark });

  test('writes nothing of an unreadable pair, and everything else of the theme', () => {
    const target = root();
    applyThemeItem(target, theme({ fg: '#303030', bg: '#303030', accent: '#0b57d0' }), 'dark', page);
    expect(Object.fromEntries(target.set)).toEqual({ '--accent': '#0b57d0' });
  });

  test('a size of 0 is dropped even where no colour can be read', () => {
    const target = root();
    applyThemeItem(target, theme({ 'text-base': '0', 'text-sm': '12px' }), 'dark');
    expect(Object.fromEntries(target.set)).toEqual({ '--text-sm': '12px' });
  });

  test('without a reader (a page that cannot judge) the theme is written as it was', () => {
    const target = root();
    applyThemeItem(target, theme({ fg: '#303030', bg: '#303030' }), 'dark');
    expect(Object.fromEntries(target.set)).toEqual({ '--fg': '#303030', '--bg': '#303030' });
  });
});
