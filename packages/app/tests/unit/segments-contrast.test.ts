/**
 * THE FOUR SEGMENTS' COLOURS (`ui/segments.tsx`, `--seg-*` in base-palette.css): the name of a segment, drawn in its colour mixed into the text colour,
 * reads at 4.5 : 1 on the segment's own faint ground, in the light and the dark mode, measured on the real tokens and the real mix percentages of the agenda's stylesheet.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'bun:test';
import { DEFAULT_STYLE, PALETTES } from '../../src/theme/catalog.ts';
import { readPaletteCss, readStyleFile, readStylePackCss } from '../../src/testing/theme-css.ts';
import { SEGMENTS } from '../../src/ui/segments.tsx';
import { ratioOf, resolveColour, tokenMap, type ThemeMode } from '../support/theme-tokens.ts';

const baseStyle = readStyleFile('tokens/base-style.css');
const basePalette = readStyleFile('tokens/base-palette.css');
const palette = (PALETTES[0] as { readonly id: string }).id;
const css = readFileSync(join(import.meta.dir, '../../../plugins/agenda/app/features/agenda/ask-page.css'), 'utf8');
const mixOf = (pattern: RegExp): string => {
  const found = pattern.exec(css);
  expect(found, `${pattern} is in ask-page.css`).not.toBeNull();
  return found?.[1] as string;
};
const INK = mixOf(/color:\s*color-mix\(in srgb, var\(--seg\) (\d+)%, var\(--fg\)\)/u);
const GROUND = mixOf(/background:\s*color-mix\(in srgb, var\(--seg\) (\d+)%, var\(--surface\)\)/u);

const mapOf = (mode: ThemeMode): Map<string, string> =>
  new Map(
    tokenMap(
      { baseStyle, basePalette, palette: readPaletteCss(palette), style: readStylePackCss(DEFAULT_STYLE) },
      { mode, palette, style: DEFAULT_STYLE },
    ),
  );

describe('the four segments', () => {
  it('are four, each with its own name, role token and sign', () => {
    expect(SEGMENTS.map(each => each.name)).toEqual(['What you wanted', 'Based on', 'Around it', 'Where we are']);
    expect(new Set(SEGMENTS.map(each => each.token)).size).toBe(4);
    for (const each of SEGMENTS) expect(basePalette).toContain(`${each.token}:`);
  });

  for (const mode of ['light', 'dark'] as const)
    for (const each of SEGMENTS)
      it(`${each.name}: its name reads 4.5 : 1 on its ground (${mode})`, () => {
        const map = mapOf(mode);
        map.set('seg-ink', `color-mix(in srgb, var(${each.token}) ${INK}%, var(--fg))`);
        map.set('seg-ground', `color-mix(in srgb, var(${each.token}) ${GROUND}%, var(--surface))`);
        const ink = resolveColour(map, 'seg-ink');
        const ground = resolveColour(map, 'seg-ground');
        const page = resolveColour(map, 'bg');
        if (!ink.ok || !ground.ok || !page.ok) throw new Error(JSON.stringify({ ink, ground, page }));
        expect(ratioOf(ink.colour, ground.colour, page.colour)).toBeGreaterThanOrEqual(4.5);
      });
});
