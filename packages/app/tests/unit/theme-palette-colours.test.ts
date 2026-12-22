/** Palette contrast floors and discovery order, measured without a browser. */
import { describe, expect, it } from 'bun:test';
import { PALETTE_PACKS } from '../../src/generated/theme-packs.ts';
import { DEFAULT_PALETTE, PALETTE_IDS, PALETTES } from '../../src/theme/catalog.ts';
import { readPaletteCss, readStyleFile } from '../../src/testing/theme-css.ts';
import { ratioOf, resolveColour, tokenMap } from '../support/theme-tokens.ts';

const NEW_PALETTES = [
  'vaporwave',
  'hacker',
  'vintage',
  'mesh',
  'aurora',
  'afterglow',
  'briefing',
  'watercolour',
] as const;
const MODES = ['light', 'dark'] as const;

const withoutComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//gu, '');

/** The declarations of the one block `[data-palette='<id>'][data-mode='<mode>']`, by token name. */
function block(palette: string, mode: string): Record<string, string> {
  const css = withoutComments(readPaletteCss(palette));
  const rule = new RegExp(
    `:root\\[data-palette='${palette}'\\]\\[data-mode='${mode}'\\]\\s*,[^{]*\\{([^}]*)\\}`,
    'u',
  ).exec(css);
  expect(rule, `${palette} ${mode} block`).not.toBeNull();
  const out: Record<string, string> = {};
  for (const match of (rule?.[1] ?? '').matchAll(/(--[\w-]+)\s*:\s*([^;]+);/gu))
    out[match[1] as string] = (match[2] as string).trim();
  return out;
}

const channel = (value: number): number => {
  const s = value / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const luminance = (hex: string): number => {
  const n = Number.parseInt(hex.slice(1), 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
};
const ratio = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

for (const id of NEW_PALETTES)
  for (const mode of MODES)
    describe(`${id} ${mode}`, () => {
      const tokens = block(id, mode);
      const hexOf = (name: string): string => {
        const value = tokens[`--${name}`] ?? '';
        expect(value, `--${name} is a literal colour`).toMatch(/^#[0-9a-f]{6}$/u);
        return value;
      };

      it('reads: body ink 7:1, muted ink and the accent as text 4.5:1 on every surface', () => {
        for (const surface of ['bg', 'surface', 'surface-2', 'surface-3', 'code-bg', 'user-bg']) {
          // Code is read in its own ink (a palette may draw code on a navy block in both modes: Briefing, as its reference does).
          const ink = surface === 'code-bg' ? 'code-fg' : 'fg';
          expect(ratio(hexOf(ink), hexOf(surface)), `${ink} on ${surface}`).toBeGreaterThanOrEqual(7);
          if (surface !== 'code-bg')
            expect(ratio(hexOf('muted'), hexOf(surface)), `muted on ${surface}`).toBeGreaterThanOrEqual(4.5);
        }
        for (const surface of ['bg', 'surface', 'surface-2'])
          expect(ratio(hexOf('accent'), hexOf(surface)), `accent on ${surface}`).toBeGreaterThanOrEqual(4.5);
        expect(ratio(hexOf('accent-fg'), hexOf('accent')), 'ink on an accent fill').toBeGreaterThanOrEqual(4.5);
        expect(ratio(hexOf('nav-sel-fg'), hexOf('nav-sel-bg')), 'selected nav row').toBeGreaterThanOrEqual(4.5);
        expect(ratio(hexOf('nav-sel-sub'), hexOf('nav-sel-bg')), 'selected nav row, sub line').toBeGreaterThanOrEqual(
          4.5,
        );
      });

      it('keeps the control edge and the focus ring at 3:1 on the page, a surface and a checked row', () => {
        for (const surface of ['bg', 'surface']) {
          expect(ratio(hexOf('border-strong'), hexOf(surface)), `edge on ${surface}`).toBeGreaterThanOrEqual(3);
          expect(ratio(hexOf('focus-color'), hexOf(surface)), `ring on ${surface}`).toBeGreaterThanOrEqual(3);
        }
        expect(ratio(hexOf('focus-color'), hexOf('nav-sel-bg')), 'ring on a checked row').toBeGreaterThanOrEqual(3);
      });

      it('keeps status ink readable on its own tint and on the surface, and syntax on the code ground', () => {
        for (const status of ['ok', 'warn', 'err']) {
          expect(ratio(hexOf(status), hexOf(`${status}-bg`)), `${status} on its tint`).toBeGreaterThanOrEqual(4.5);
          expect(ratio(hexOf(status), hexOf('surface')), `${status} on surface`).toBeGreaterThanOrEqual(4.5);
        }
        for (const syntax of [
          'comment',
          'keyword',
          'string',
          'function',
          'type',
          'number',
          'property',
          'meta',
          'punct',
          'addition',
          'deletion',
        ])
          expect(ratio(hexOf(`syn-${syntax}`), hexOf('code-bg')), `syntax ${syntax}`).toBeGreaterThanOrEqual(4.5);
        for (const tool of ['bash', 'read', 'edit', 'write', 'patch', 'search', 'plan', 'wait', 'generic'])
          expect(ratio(hexOf(`tool-${tool}`), hexOf('surface')), `tool ${tool}`).toBeGreaterThanOrEqual(3);
      });
    });

describe('text stays readable where a page scrolls it over a style’s hills, in every palette', () => {
  /** The light default palette lives in the base sheet, so its pack leaves these out. */
  const base = Object.fromEntries(
    [
      ...withoutComments(readStyleFile('tokens/base-palette.css').split('[data-mode=')[0] as string).matchAll(
        /(--[\w-]+)\s*:\s*([^;]+);/gu,
      ),
    ].map(match => [match[1] as string, (match[2] as string).trim()]),
  );
  const HEX = /^#[0-9a-f]{6}$/u;
  for (const id of PALETTE_IDS)
    for (const mode of MODES)
      it(`${id} ${mode}: every ink is 4.5:1 on each hill`, () => {
        const own = block(id, mode);
        const read = (name: string): string => {
          const value = own[name] ?? base[name] ?? '';
          const inner = /^var\((--[\w-]+)\)$/u.exec(value)?.[1];
          return inner === undefined ? value : read(inner);
        };
        let judged = 0;
        for (const hill of ['--hill-far', '--hill-mid', '--hill-near']) {
          expect(read(hill), hill).toMatch(HEX);
          for (const ink of ['fg', 'fg-soft', 'muted', 'faint', 'chrome-fg', 'accent', 'ok', 'warn', 'err', 'pend']) {
            const value = read(`--${ink}`);
            if (!HEX.test(value)) continue; // a mixed ink (Mission, Pop Art) has no literal to judge here
            judged += 1;
            expect(ratio(value, read(hill)), `${ink} on ${hill}`).toBeGreaterThanOrEqual(4.5);
          }
        }
        expect(judged).toBeGreaterThanOrEqual(24);
      });
});

describe('the syntax ramp: eight roles, eight colours, on the code ground and the selected line, in every palette', () => {
  const ROLES = ['keyword', 'string', 'function', 'type', 'number', 'property', 'meta', 'comment'] as const;
  const baseStyle = readStyleFile('tokens/base-style.css');
  const basePalette = readStyleFile('tokens/base-palette.css');
  for (const { id } of PALETTES)
    for (const mode of MODES)
      it(`${id} ${mode}: every role differs and holds 4.5:1 on code-bg, code-sel-bg, and the added and removed rows`, () => {
        const map = tokenMap(
          { baseStyle, basePalette, palette: readPaletteCss(id), style: '' },
          { mode, palette: id, style: 'studio' },
        );
        const colour = (name: string) => {
          const resolved = resolveColour(map, name);
          if (!resolved.ok) throw new Error(`${name}: ${resolved.reason}`);
          return resolved.colour;
        };
        const page = colour('bg');
        for (const ground of ['code-bg', 'code-sel-bg'])
          for (const role of [...ROLES, 'punct', 'addition', 'deletion'])
            expect(ratioOf(colour(`syn-${role}`), colour(ground), page), `${role} on ${ground}`).toBeGreaterThanOrEqual(
              4.5,
            );
        // The Files diff colours its added and removed rows by syntax: every reading colour, the plain ink, the sign and the line
        // numbers are also read on those rows. A palette whose code ground is dark in both modes (Briefing) names its own row
        // grounds and inks (`--diff-*`); the rest use the status tints and ink.
        const own = (name: string, fallback: string) => (resolveColour(map, name).ok ? name : fallback);
        const rowFor = (kind: 'add' | 'del') => ({
          ground: colour(own(`diff-${kind}-bg`, kind === 'add' ? 'ok-bg' : 'err-bg')),
          ink: colour(own('diff-fg', 'fg')),
          sign: colour(own(`diff-${kind}-sign`, kind === 'add' ? 'ok' : 'err')),
          number: colour(own('diff-num', 'muted')),
        });
        for (const kind of ['add', 'del'] as const) {
          const row = rowFor(kind);
          for (const role of [...ROLES, 'punct'])
            expect(ratioOf(colour(`syn-${role}`), row.ground, page), `${role} on a ${kind} row`).toBeGreaterThanOrEqual(
              4.5,
            );
          for (const [what, ink] of Object.entries({ ink: row.ink, sign: row.sign, number: row.number }))
            expect(ratioOf(ink, row.ground, page), `${what} on a ${kind} row`).toBeGreaterThanOrEqual(4.5);
        }
        expect(new Set(ROLES.map(role => JSON.stringify(colour(`syn-${role}`)))).size).toBe(ROLES.length);
      });
});

describe('chart series stay apart: the first five 60 and all eight 30 apart in RGB (of 441), in every palette and mode', () => {
  const baseStyle = readStyleFile('tokens/base-style.css');
  const basePalette = readStyleFile('tokens/base-palette.css');
  for (const { id } of PALETTES)
    for (const mode of MODES)
      it(`${id} ${mode}`, () => {
        const map = tokenMap(
          { baseStyle, basePalette, palette: readPaletteCss(id), style: '' },
          { mode, palette: id, style: 'studio' },
        );
        const series = [1, 2, 3, 4, 5, 6, 7, 8].map(n => {
          const resolved = resolveColour(map, `viz-${n}`);
          if (!resolved.ok) throw new Error(`viz-${n}: ${resolved.reason}`);
          return resolved.colour;
        });
        for (let i = 0; i < 8; i++)
          for (let j = i + 1; j < 8; j++) {
            const a = series[i] as (typeof series)[number];
            const b = series[j] as (typeof series)[number];
            const apart = Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);
            expect(apart, `viz-${i + 1} / viz-${j + 1}`).toBeGreaterThanOrEqual(j < 5 ? 60 : 30);
          }
      });
});

describe('palettes are packs: one folder each, discovered, nothing listed by hand (G2 U3)', () => {
  it('discovers every palette from its folder, in picker order, with exactly one default', () => {
    expect(PALETTE_PACKS.map(pack => pack.id)).toEqual([...PALETTE_IDS]);
    const orders = PALETTE_PACKS.map(pack => pack.order);
    expect(orders).toEqual([...orders].sort((a, b) => a - b));
    expect(new Set(orders).size).toBe(orders.length);
    expect(PALETTE_PACKS.filter(pack => 'default' in pack).map(pack => pack.id)).toEqual(['studio']);
    expect(DEFAULT_PALETTE).toBe('studio');
    expect(PALETTES.map(entry => entry.label)).toEqual(PALETTE_PACKS.map(pack => pack.label));
  });

  it('states in each dark block every token the default palette’s dark block sets, so the unqualified dark baseline changes none', () => {
    const baseline = Object.keys(PALETTE_PACKS.find(pack => 'default' in pack)?.dark ?? {});
    expect(baseline.length).toBeGreaterThan(50);
    for (const pack of PALETTE_PACKS)
      expect(
        baseline.filter(name => !(name in pack.dark)),
        `${pack.id} dark`,
      ).toEqual([]);
  });
});
