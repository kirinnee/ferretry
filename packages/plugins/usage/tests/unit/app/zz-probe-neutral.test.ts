import { it } from 'bun:test';
import { PALETTE_IDS, STYLE_IDS } from '../../../../../app/src/theme/catalog.ts';
import { readPaletteCss, readStyleFile, readStylePackCss } from '../../../../../app/src/testing/theme-css.ts';
import { resolveColour, tokenMap, type Rgba, type ThemeMode } from '../../../../../app/tests/support/theme-tokens.ts';

const linear = (c: number): number => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
const lab = ({ r, g, b }: Rgba) => {
  const [lr, lg, lb] = [linear(r), linear(g), linear(b)] as const;
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ] as const;
};
const dist = (a: Rgba, b: Rgba) => {
  const x = lab(a),
    y = lab(b);
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
};
const flat = (c: Rgba, p: Rgba): Rgba => ({
  a: 1,
  r: c.r * c.a + p.r * (1 - c.a),
  g: c.g * c.a + p.g * (1 - c.a),
  b: c.b * c.a + p.b * (1 - c.a),
});
const CANDIDATES = ['faint', 'muted', 'border', 'border-strong', 'fg-soft', 'divider-color', 'surface-3', 'chrome-fg'];
const FILLED = ['viz-1', 'viz-2', 'viz-3', 'viz-4', 'viz-5', 'viz-6', 'viz-7'];

it('probe: how far each neutral token is from every chart colour', () => {
  const baseStyle = readStyleFile('tokens/base-style.css');
  const basePalette = readStyleFile('tokens/base-palette.css');
  const style = STYLE_IDS[0] as string;
  const worst = new Map<string, { d: number; at: string }>();
  const vsBg = new Map<string, number>();
  for (const palette of PALETTE_IDS)
    for (const mode of ['light', 'dark'] as ThemeMode[]) {
      const tokens = tokenMap(
        { baseStyle, basePalette, palette: readPaletteCss(palette), style: readStylePackCss(style) },
        { mode, palette, style },
      );
      const bg = resolveColour(tokens, 'bg');
      if (!bg.ok) continue;
      const colour = (name: string) => {
        const c = resolveColour(tokens, name);
        return c.ok ? flat(c.colour, bg.colour) : undefined;
      };
      for (const candidate of CANDIDATES) {
        const c = colour(candidate);
        if (c === undefined) {
          worst.set(`${candidate} (missing)`, { d: -1, at: `${palette} ${mode}` });
          continue;
        }
        for (const name of FILLED) {
          const f = colour(name);
          if (f === undefined) continue;
          const d = dist(c, f);
          const prev = worst.get(candidate);
          if (prev === undefined || d < prev.d) worst.set(candidate, { d, at: `${palette} ${mode} ${name}` });
        }
        const against = dist(c, bg.colour);
        vsBg.set(candidate, Math.min(vsBg.get(candidate) ?? 9, against));
      }
    }
  for (const candidate of CANDIDATES)
    console.log(
      `PROBE ${candidate}: nearest chart colour ${(worst.get(candidate)?.d ?? -2).toFixed(3)} at ${worst.get(candidate)?.at ?? '?'}; nearest to the page ${(vsBg.get(candidate) ?? -1).toFixed(3)}`,
    );
});
