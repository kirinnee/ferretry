/**
 * NO TWO KINDS OF TIME LOOK ALIKE, in any theme. For every palette × mode (a style never changes a colour) this resolves the colour of
 * each kind of time the way the browser would (`--viz-n`, `--faint`, …), no browser, and asks for the OKLab distance between every
 * pair. The bar is {@link MIN_DISTANCE}: about twice the smallest difference an eye tells apart on a screen (≈ 0.02), so two kinds
 * that miss it would be told apart by their stripes or their words only. A pair of chart colours of a theme that misses it is NOT
 * lowered past: it is listed in {@link KNOWN} by its exact identity, and the ledger is compared BOTH ways like the theme matrix's.
 */
import { describe, expect, it } from 'bun:test';
import { PALETTE_IDS, STYLE_IDS } from '../../../../../app/src/theme/catalog.ts';
import { readPaletteCss, readStyleFile, readStylePackCss } from '../../../../../app/src/testing/theme-css.ts';
import { resolveColour, tokenMap, type Rgba, type ThemeMode } from '../../../../../app/tests/support/theme-tokens.ts';
import type { TimeKind } from '../../../contract/index.ts';
import { DASHED_KINDS, HOLLOW_KINDS, KIND_TONE } from '../../../app/features/time/time-model.ts';

/** OKLab distance below which two colours count as "the same or nearly": twice the ~0.02 an eye can just tell apart. */
const MIN_DISTANCE = 0.04;
/**
 * The kinds that are not work (idle, nothing recorded) are drawn as an outline, a different FORM, and still must not LOOK like a
 * kind of work in the same hue: held to a stricter bar against every kind of work, so a dark-blue "idle" beside a dark-blue "model"
 * (the owner's own complaint, in Paint with Watercolour colours) fails here.
 */
const HOLLOW_DISTANCE = 0.08;
/** The two hollow kinds are told apart by FORM (solid or dashed outline), so their colours may sit as close as an eye can just tell apart. */
const HOLLOW_PAIR_DISTANCE = 0.02;
const MODES: readonly ThemeMode[] = ['light', 'dark'];
const KINDS = Object.keys(KIND_TONE) as TimeKind[];

/** Pairs of kinds a theme draws too alike, pinned by identity (`palette mode a|b`) with the reason; empty means none. */
const KNOWN: ReadonlyMap<string, string> = new Map();

const linear = (channel: number): number => {
  const s = channel / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};

/** sRGB (0–255) to OKLab. */
function oklab({ r, g, b }: Pick<Rgba, 'r' | 'g' | 'b'>): readonly [number, number, number] {
  const [lr, lg, lb] = [linear(r), linear(g), linear(b)] as const;
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

const distance = (a: Rgba, b: Rgba): number => {
  const [l1, a1, b1] = oklab(a);
  const [l2, a2, b2] = oklab(b);
  return Math.hypot(l1 - l2, a1 - a2, b1 - b2);
};

/** A translucent colour painted over the page, which is what the eye sees. */
const flat = (colour: Rgba, page: Rgba): Rgba => ({
  a: 1,
  r: colour.r * colour.a + page.r * (1 - colour.a),
  g: colour.g * colour.a + page.g * (1 - colour.a),
  b: colour.b * colour.a + page.b * (1 - colour.a),
});

const baseStyle = readStyleFile('tokens/base-style.css');
const basePalette = readStyleFile('tokens/base-palette.css');
const style = STYLE_IDS[0] as string;

/** `var(--viz-1)` → `viz-1`. */
const tokenOf = (tone: string): string => /^var\(--([a-z0-9-]+)\)$/u.exec(tone)?.[1] ?? '';

describe('the colours of the kinds of time', () => {
  it('are theme tokens, and no kind draws in the accent (it is the colour of a link and of the model in some themes)', () => {
    for (const kind of KINDS) {
      expect(tokenOf(KIND_TONE[kind]), kind).not.toBe('');
      expect(KIND_TONE[kind], kind).not.toBe('var(--accent)');
    }
  });

  it('are all different from each other, in every palette and both modes', () => {
    const missed = new Set<string>();
    const worst: string[] = [];
    const nearest = new Map<string, number>();
    for (const palette of PALETTE_IDS) {
      const map = (mode: ThemeMode) =>
        tokenMap(
          { baseStyle, basePalette, palette: readPaletteCss(palette), style: readStylePackCss(style) },
          { mode, palette, style },
        );
      for (const mode of MODES) {
        const tokens = map(mode);
        const page = resolveColour(tokens, 'bg');
        expect(page.ok, `${palette} ${mode}: --bg`).toBe(true);
        if (!page.ok) continue;
        const colours = KINDS.map(kind => {
          const found = resolveColour(tokens, tokenOf(KIND_TONE[kind]));
          expect(found.ok, `${palette} ${mode}: ${KIND_TONE[kind]}`).toBe(true);
          return found.ok ? flat(found.colour, page.colour) : page.colour;
        });
        for (let i = 0; i < KINDS.length; i += 1)
          for (let j = i + 1; j < KINDS.length; j += 1) {
            const apart = distance(colours[i] as Rgba, colours[j] as Rgba);
            const hollow = HOLLOW_KINDS.has(KINDS[i] as TimeKind) !== HOLLOW_KINDS.has(KINDS[j] as TimeKind);
            const bothHollow = HOLLOW_KINDS.has(KINDS[i] as TimeKind) && HOLLOW_KINDS.has(KINDS[j] as TimeKind);
            const group = bothHollow ? 'two hollow' : hollow ? 'hollow' : 'filled';
            nearest.set(group, Math.min(nearest.get(group) ?? 1, apart));
            if (apart < (bothHollow ? HOLLOW_PAIR_DISTANCE : hollow ? HOLLOW_DISTANCE : MIN_DISTANCE)) {
              missed.add(`${palette} ${mode} ${String(KINDS[i])}|${String(KINDS[j])}`);
              worst.push(`${palette} ${mode} ${String(KINDS[i])}|${String(KINDS[j])} = ${apart.toFixed(3)}`);
            }
          }
      }
    }
    console.log(
      `nearest pair of kinds over every palette and mode: hollow against filled ${(nearest.get('hollow') ?? 0).toFixed(3)} (bar ${String(HOLLOW_DISTANCE)}), filled against filled ${(nearest.get('filled') ?? 0).toFixed(3)} (bar ${String(MIN_DISTANCE)}), the two hollow kinds ${(nearest.get('two hollow') ?? 0).toFixed(3)} (bar ${String(HOLLOW_PAIR_DISTANCE)}, and told by form)`,
    );
    // Both ways: a miss nobody pinned fails, and a pin whose miss is gone fails.
    expect(
      [...missed].filter(id => !KNOWN.has(id)),
      worst.join('\n'),
    ).toEqual([]);
    expect([...KNOWN.keys()].filter(id => !missed.has(id))).toEqual([]);
  });

  it('tells the two hollow kinds apart by form: one outline is solid, the other dashed, and no kind of work is hollow', () => {
    const hollow = KINDS.filter(kind => HOLLOW_KINDS.has(kind));
    expect(hollow.sort()).toEqual(['idle', 'none']);
    expect(hollow.map(kind => DASHED_KINDS.has(kind)).sort()).toEqual([false, true]);
    for (const kind of KINDS) if (!HOLLOW_KINDS.has(kind)) expect(DASHED_KINDS.has(kind), kind).toBe(false);
  });
});
