/**
 * THE RENDERER CONTRACT, HELD TO EVERY THEME (`src/theme/render-contract.ts`). For every style × palette × mode this resolves the
 * token map the browser would build, with no browser (`tests/support/theme-tokens.ts`), and checks the promise a renderer relies on:
 *
 *  - every `RENDER_PALETTE_TOKENS` and `RENDER_STYLE_TOKENS` entry resolves to a value: nothing dangling, no cycle, every chain
 *    ends in a literal within 8 hops;
 *  - every keyword slot a stylesheet cannot branch on is one of its allowed words;
 *  - every `renderContrastPairs` pair meets its floor (text 4.5:1, chart marks 3:1, and on High contrast body text 7:1).
 *
 * A miss names the file, the token or pair and the measured ratio. A miss that exists today and is not this test's to fix is
 * PINNED in `KNOWN` by its exact identity with the reason, and the observed set is compared with the pinned set BOTH ways: a miss
 * nobody pinned fails, and a pin whose miss is gone fails, so the ledger neither grows silently nor goes stale.
 *
 * Scope, stated so nobody trusts it for more: this is a STATIC pass. Blocks inside `@media` (and any other at-rule) are skipped by the
 * resolver, so it holds the desktop, no-preference baseline; what a media query overrides is the browser matrix's to hold (U9). A
 * value the resolver cannot turn into something measurable (a CSS-wide keyword, a colour syntax it does not read) is a FAILURE, never
 * a skip.
 *
 * Size: 16 styles × 12 palettes × 2 modes = 384 combinations resolve 95 tokens each, and 24 palette × mode pairs are measured
 * (a style never changes a colour, so a ratio is a property of the palette and the mode).
 */
import { describe, expect, it } from 'bun:test';
import { APP_PAIRS } from '../../src/theme/contrast-floor.ts';
import {
  RENDER_KEYWORD_SLOTS,
  RENDER_PALETTE_TOKENS,
  RENDER_STYLE_TOKENS,
  renderContrastPairs,
} from '../../src/theme/render-contract.ts';
import { PALETTES, STYLES } from '../../src/theme/catalog.ts';
import { readPaletteCss, readStyleFile, readStylePackCss, readThemeCss } from '../../src/testing/theme-css.ts';
import {
  MAX_HOPS,
  ratioOf,
  resolveColour,
  resolveToken,
  tokenMap,
  type ThemeMode,
  type ThemeSources,
} from '../support/theme-tokens.ts';

const MODES: readonly ThemeMode[] = ['light', 'dark'];
const HIGH_CONTRAST = 'contrast';

const baseStyle = readStyleFile('tokens/base-style.css');
const basePalette = readStyleFile('tokens/base-palette.css');
const sourcesOf = (style: string, palette: string): ThemeSources => ({
  baseStyle,
  basePalette,
  palette: readPaletteCss(palette),
  style: readStylePackCss(style),
});

/** Every miss of one combination, each as `path | what | got`. */
function problems(sources: ThemeSources, style: string, palette: string, mode: ThemeMode): readonly string[] {
  const out: string[] = [];
  const map = tokenMap(sources, { mode, palette, style });
  const at = `theme/packs/style/${style}/style.css × theme/packs/palette/${palette}/palette.ts × ${mode}`;
  for (const token of [...RENDER_PALETTE_TOKENS, ...RENDER_STYLE_TOKENS]) {
    const resolved = resolveToken(map, token);
    if (!resolved.ok) out.push(`${at} | ${token} | ${resolved.reason}`);
  }
  for (const [slot, allowed] of Object.entries(RENDER_KEYWORD_SLOTS)) {
    const resolved = resolveToken(map, slot);
    if (!resolved.ok) out.push(`${at} | ${slot} | ${resolved.reason}`);
    else if (!(allowed as readonly string[]).includes(resolved.value))
      out.push(`${at} | ${slot} | "${resolved.value}" is not one of ${allowed.join(', ')}`);
  }
  return out;
}

/** Every contrast miss of one palette × mode, each as `path | ink on ground | ratio`. */
function contrastMisses(sources: ThemeSources, palette: string, mode: ThemeMode): readonly string[] {
  const out: string[] = [];
  const map = tokenMap(sources, { mode, palette, style: 'studio' });
  const at = `theme/packs/palette/${palette}/palette.ts × ${mode}`;
  const page = resolveColour(map, 'bg');
  if (!page.ok) out.push(`${at} | bg | cannot be measured: ${page.reason}`);
  for (const pair of renderContrastPairs(palette === HIGH_CONTRAST)) {
    const ink = resolveColour(map, pair.ink);
    const ground = resolveColour(map, pair.ground);
    const unmeasurable = [ink, ground].find(each => !each.ok);
    if (unmeasurable !== undefined && !unmeasurable.ok) {
      out.push(`${at} | ${pair.ink} on ${pair.ground} | cannot be measured: ${unmeasurable.reason}`);
      continue;
    }
    if (!ink.ok || !ground.ok || !page.ok) continue; // already reported above
    const ratio = ratioOf(ink.colour, ground.colour, page.colour);
    if (ratio < pair.floor)
      out.push(`${at} | ${pair.ink} on ${pair.ground} | ${ratio.toFixed(2)}:1, needs ${pair.floor}:1`);
  }
  return out;
}

/**
 * Misses that exist and are pinned, `identity -> why`. A pin is an identity, not a tolerance: it goes stale the day the miss is
 * fixed and then fails (`pins nothing that no longer misses`). The ledger is empty: the one pin it held (`--md-link-weight:
 * inherit`, a CSS-wide keyword that computes to nothing) is now an OPTIONAL render token (`RENDER_OPTIONAL_STYLE_TOKENS`): a link
 * keeps the weight of the text around it, so a style that names none says nothing (G2 U5). A new miss is a failure to fix, not a
 * line to add here without a reason.
 */
const KNOWN: Readonly<Record<string, string>> = {};
/** What a fixture found that nobody pinned. */
const unpinned = (lines: readonly string[]): readonly string[] => lines.filter(line => !(line in KNOWN));

describe('the resolver', () => {
  const sources = (palette: string, style = ''): ThemeSources => ({ baseStyle: '', basePalette: '', palette, style });
  const choice = { mode: 'dark', palette: 'p', style: 's' } as const;

  it('resolves a colour through the theme stylesheet import tree', () => {
    const map = tokenMap({ baseStyle: readThemeCss(), basePalette: '', palette: '', style: '' }, choice);
    expect(resolveColour(map, 'bg')).toMatchObject({ ok: true });
  });

  it('layers a mode block over its palette block over the base, whatever the file order', () => {
    const map = tokenMap(
      {
        baseStyle: '',
        basePalette: ':root, [data-swatch] { --bg: #ffffff; --fg: #000000; }',
        palette: [
          ":root[data-palette='p'][data-mode='dark'], [data-swatch][data-palette='p'][data-mode='dark'] { --bg: #111111; }",
          ":root[data-palette='p'], [data-swatch][data-palette='p'] { --bg: #222222; --fg: #eeeeee; }",
          ":root[data-palette='q'] { --fg: #123456; }",
        ].join('\n'),
        style: "@media (max-width: 640px) { :root[data-style='s'] { --fg: #abcdef; } }",
      },
      choice,
    );
    expect(map.get('bg')).toBe('#111111');
    expect(map.get('fg')).toBe('#eeeeee');
  });

  it('follows var() chains, fallbacks and rgb(var(--channels) / alpha) to a colour', () => {
    const map = tokenMap(
      sources(
        ":root[data-palette='p'] { --a: var(--b); --b: var(--missing, #336699); --rgb: 10 20 30; --c: rgb(var(--rgb) / 0.5); }",
      ),
      choice,
    );
    expect(resolveToken(map, 'a')).toEqual({ ok: true, value: '#336699' });
    expect(resolveColour(map, 'c')).toEqual({ colour: { a: 0.5, b: 30, g: 20, r: 10 }, ok: true });
  });

  it('mixes in sRGB, with the share of the second colour defaulting to the rest', () => {
    const map = tokenMap(
      sources(
        ":root[data-palette='p'] { --m: color-mix(in srgb, #000000, #ffffff); --n: color-mix(in srgb, #000000 25%, #ffffff); }",
      ),
      choice,
    );
    expect(resolveColour(map, 'm')).toEqual({ colour: { a: 1, b: 127.5, g: 127.5, r: 127.5 }, ok: true });
    expect(resolveColour(map, 'n')).toEqual({ colour: { a: 1, b: 191.25, g: 191.25, r: 191.25 }, ok: true });
  });

  it('refuses a dangling var(), a cycle and a chain over the hop limit, naming the token', () => {
    const chain = Array.from({ length: MAX_HOPS + 2 }, (_, i) => `--h${i}: var(--h${i + 1});`).join(' ');
    const map = tokenMap(
      sources(
        `:root[data-palette='p'] { --dangling: var(--nowhere); --x: var(--y); --y: var(--x); ${chain} --h${MAX_HOPS + 2}: #fff; }`,
      ),
      choice,
    );
    expect(resolveToken(map, 'dangling')).toMatchObject({ ok: false, reason: expect.stringContaining('--nowhere') });
    expect(resolveToken(map, 'x')).toMatchObject({ ok: false, reason: expect.stringContaining('cycle') });
    expect(resolveToken(map, 'h0')).toMatchObject({ ok: false, reason: expect.stringContaining('hops') });
    expect(resolveToken(map, 'unset')).toMatchObject({ ok: false });
  });
});

describe('every style × palette × mode resolves the contract', () => {
  const observed: string[] = [];
  for (const style of STYLES)
    for (const palette of PALETTES)
      for (const mode of MODES) observed.push(...problems(sourcesOf(style.id, palette.id), style.id, palette.id, mode));

  it('leaves no token dangling and no keyword outside its set', () => {
    expect(unpinned(observed)).toEqual([]);
  });

  it('pins nothing that no longer misses', () => {
    const seen = new Set(observed);
    expect(Object.keys(KNOWN).filter(key => !seen.has(key))).toEqual([]);
  });
});

describe('every palette × mode meets the contract contrast', () => {
  const observed: string[] = [];
  for (const palette of PALETTES)
    for (const mode of MODES) observed.push(...contrastMisses(sourcesOf('studio', palette.id), palette.id, mode));

  it('has no miss that is not pinned', () => {
    expect(observed.filter(line => !(line in KNOWN))).toEqual([]);
  });

  it('pins nothing that no longer misses', () => {
    const seen = new Set([...observed]);
    expect(Object.keys(KNOWN).filter(key => !seen.has(key))).toEqual([]);
  });
});

/** Every miss of the pairs the app promises beyond the contract (`APP_PAIRS`: the top bar, a bubble, the soft and strong accent, faint notes, the focus ring). */
function appPairMisses(sources: ThemeSources, palette: string, mode: ThemeMode): readonly string[] {
  const map = tokenMap(sources, { mode, palette, style: 'studio' });
  const at = `theme/packs/palette/${palette}/palette.ts × ${mode}`;
  const out: string[] = [];
  for (const pair of APP_PAIRS) {
    const ink = resolveColour(map, pair.ink);
    const ground = resolveColour(map, pair.ground);
    // A see-through ground is drawn on what the pair says, else on the panel (`card-bg`).
    const under = resolveColour(map, 'over' in pair ? pair.over : 'card-bg');
    if (!ink.ok || !ground.ok || !under.ok) {
      out.push(`${at} | ${pair.ink} on ${pair.ground} | cannot be measured`);
      continue;
    }
    const ratio = ratioOf(ink.colour, ground.colour, under.colour);
    if (ratio < pair.floor)
      out.push(`${at} | ${pair.ink} on ${pair.ground} | ${ratio.toFixed(2)}:1, needs ${pair.floor}:1`);
  }
  return out;
}

describe('every palette × mode meets the pairs the app adds', () => {
  const observed: string[] = [];
  for (const palette of PALETTES)
    for (const mode of MODES) observed.push(...appPairMisses(sourcesOf('studio', palette.id), palette.id, mode));

  it('has no miss that is not pinned (a theme that sets one colour of a pair is judged against the palette’s own other one)', () => {
    expect(observed.filter(line => !(line in KNOWN))).toEqual([]);
  });
});

describe('a removed token fails, naming the pack file and the token', () => {
  it('reports a palette that lost --accent, in the combination it breaks', () => {
    const sources = sourcesOf('studio', 'geist');
    // `--accent` is also in the base, so the copy loses it there too: the palette then has nothing to inherit.
    const without = (css: string): string => css.replace(/^\s*--accent:[^;]*;$/gmu, '');
    const broken = { ...sources, basePalette: without(sources.basePalette), palette: without(sources.palette) };
    const found = problems(broken, 'studio', 'geist', 'light');
    expect(
      found.some(line => line.includes('theme/packs/palette/geist/palette.ts') && line.includes('| accent |')),
    ).toBe(true);
    expect(unpinned(problems(sources, 'studio', 'geist', 'light'))).toEqual([]);
  });

  it('reports a style that lost a prose slot, and a keyword outside its set', () => {
    const sources = sourcesOf('mission', 'studio');
    const broken = {
      ...sources,
      baseStyle: sources.baseStyle.replace(/^\s*--md-quote-bar:[^;]*;$/gmu, ''),
      style:
        sources.style.replace(/^\s*--md-quote-bar:[^;]*;$/gmu, '') +
        "\n:root[data-style='mission'] { --hm-shape: wobbly; }",
    };
    const found = problems(broken, 'mission', 'studio', 'dark');
    expect(found.some(line => line.includes('| md-quote-bar |'))).toBe(true);
    expect(found.some(line => line.includes('| hm-shape | "wobbly"'))).toBe(true);
  });
});

describe('a value the browser would not compute fails', () => {
  const palette = (css: string): ThemeSources => ({
    baseStyle: '',
    basePalette: '',
    palette: `:root[data-palette='p'] { ${css} }`,
    style: '',
  });
  const choice = { mode: 'dark', palette: 'p', style: 's' } as const;

  it.each(['initial', 'inherit', 'unset', 'revert', 'revert-layer', 'INHERIT'])(
    'rejects the CSS-wide keyword %s as an unresolved token, directly and through a var()',
    keyword => {
      const map = tokenMap(palette(`--hm-radius: ${keyword}; --via: var(--hm-radius);`), choice);
      expect(resolveToken(map, 'hm-radius')).toMatchObject({ ok: false, reason: expect.stringContaining('keyword') });
      expect(resolveToken(map, 'via')).toMatchObject({ ok: false, reason: expect.stringContaining('keyword') });
    },
  );

  it('reports a style whose contract token is a CSS-wide keyword, in the combination it breaks', () => {
    const sources = sourcesOf('mission', 'studio');
    const broken = { ...sources, style: `${sources.style}\n:root[data-style='mission'] { --hm-radius: initial; }` };
    expect(problems(broken, 'mission', 'studio', 'dark').some(line => line.includes('| hm-radius |'))).toBe(true);
    expect(unpinned(problems(sources, 'mission', 'studio', 'dark'))).toEqual([]);
  });

  it('reads hsl(), hsla() and named colours, in space and comma syntax', () => {
    const map = tokenMap(
      palette(
        '--a: hsl(0 0% 100%); --b: hsla(120, 100%, 25%, 0.5); --c: hsl(240deg 100% 50% / 50%); --d: white; --e: hsl(0.5turn 100% 50%);',
      ),
      choice,
    );
    expect(resolveColour(map, 'a')).toEqual({ colour: { a: 1, b: 255, g: 255, r: 255 }, ok: true });
    expect(resolveColour(map, 'b')).toEqual({ colour: { a: 0.5, b: 0, g: 127.5, r: 0 }, ok: true });
    expect(resolveColour(map, 'c')).toEqual({ colour: { a: 0.5, b: 255, g: 0, r: 0 }, ok: true });
    expect(resolveColour(map, 'd')).toEqual({ colour: { a: 1, b: 255, g: 255, r: 255 }, ok: true });
    expect(resolveColour(map, 'e')).toEqual({ colour: { a: 1, b: 255, g: 255, r: 0 }, ok: true });
  });

  it('measures a colour written as hsl(): white on white is a contrast miss, not a pass', () => {
    const sources = sourcesOf('studio', 'geist');
    const broken = {
      ...sources,
      palette: `${sources.palette}\n:root[data-palette='geist'][data-mode='light'] { --fg: hsl(0 0% 100%); --bg: #ffffff; --surface: #ffffff; }`,
    };
    const found = contrastMisses(broken, 'geist', 'light');
    expect(found.some(line => line.includes('| fg on surface |'))).toBe(true);
    expect(contrastMisses(sources, 'geist', 'light')).toEqual([]);
  });

  it('fails a pair it cannot measure instead of skipping it', () => {
    const sources = sourcesOf('studio', 'geist');
    const broken = {
      ...sources,
      palette: `${sources.palette}\n:root[data-palette='geist'][data-mode='light'] { --fg: oklch(1 0 0); }`,
    };
    const found = contrastMisses(broken, 'geist', 'light');
    expect(found.some(line => line.includes('| fg on surface |') && line.includes('cannot be measured'))).toBe(true);
    const noPage = {
      ...sources,
      palette: `${sources.palette}\n:root[data-palette='geist'][data-mode='light'] { --bg: lab(100 0 0); }`,
    };
    expect(
      contrastMisses(noPage, 'geist', 'light').some(
        line => line.includes('| bg |') && line.includes('cannot be measured'),
      ),
    ).toBe(true);
  });
});
