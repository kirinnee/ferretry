/**
 * THE FOUR SEGMENTS' COLOURS (`ui/segments.tsx`, `--seg-*` in base-palette.css): the name of a segment, drawn in its colour mixed into the text colour,
 * reads at 4.5 : 1 on the segment's own faint ground, in the light and the dark mode, measured on the real tokens and the real mix percentages of the agenda's stylesheet.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'bun:test';
import { DEFAULT_STYLE, PALETTES } from '../../src/theme/catalog.ts';
import { readPaletteCss, readStyleFile, readStylePackCss } from '../../src/testing/theme-css.ts';
import { SEGMENTS, TOPIC_SEGMENTS } from '../../src/ui/segments.tsx';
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

const mapOf = (mode: ThemeMode, id: string = palette): Map<string, string> =>
  new Map(
    tokenMap(
      { baseStyle, basePalette, palette: readPaletteCss(id), style: readStylePackCss(DEFAULT_STYLE) },
      { mode, palette: id, style: DEFAULT_STYLE },
    ),
  );

describe('the four segments', () => {
  it('are seven in the one order of an item, each with its own name, role token and sign', () => {
    expect(SEGMENTS.map(each => each.name)).toEqual([
      'What I need from you',
      'Your choices',
      'What you wanted',
      'Based on',
      'Context',
      'Where we are',
      'What happens after your answer',
    ]);
    expect(new Set(SEGMENTS.map(each => each.token)).size).toBe(7);
    expect(new Set(SEGMENTS.map(each => each.Sign)).size).toBe(7);
    for (const each of SEGMENTS) expect(basePalette).toContain(`${each.token}:`);
  });

  it('a topic page still draws its four, in their order (the cards take the look from the same table)', () => {
    expect(TOPIC_SEGMENTS.map(each => each.name)).toEqual(['What you wanted', 'Based on', 'Context', 'Where we are']);
  });

  it('the need and its choices are the amber of a warning, what happens after is the green of ok; a closed item says "What happened after"', () => {
    expect(basePalette).toMatch(/--seg-need: var\(--warn\)/u);
    expect(basePalette).toMatch(/--seg-choices: var\(--warn\)/u);
    expect(basePalette).toMatch(/--seg-after: var\(--ok\)/u);
    expect(SEGMENTS.find(each => each.id === 'after')?.closedName).toBe('What happened after');
  });

  it('"Based on" is plum: #a8437f in the light mode and #d58ac0 in the dark one, never the patch tone that reads as an error', () => {
    expect(mapOf('light').get('seg-based')).toBe('#a8437f');
    expect(mapOf('dark').get('seg-based')).toBe('#d58ac0');
  });

  it('draws the name into the first line of a narrow segment, in a 184 px column of its own on a wide one, 8 px apart', () => {
    expect(css).toMatch(/\.fy-ask-part__box \.fy-ask-part__head \{[^}]*float: inline-start/u);
    expect(css).toMatch(
      /@container \(min-width: 640px\) \{[^@]*grid-template-columns: var\(--seg-column\) minmax\(0, 1fr\)/u,
    );
    // One variable for the column: the grid and the "More" button of a folded part use it, nothing else says a number of pixels for it.
    expect(css).toMatch(/--seg-column: 184px/u);
    expect(css.match(/var\(--seg-column\)/gu)).toHaveLength(2);
    expect(css).not.toMatch(/156px/u);
    // On a wide page the name stands on the first line of its words and a long name wraps inside its column.
    expect(css).toMatch(/\.fy-ask-part__head \{[^}]*align-self: start/u);
    expect(css).toMatch(/\.fy-ask-part__label \{[^}]*white-space: normal[^}]*overflow-wrap: anywhere/u);
    expect(css).toMatch(/\.fy-ask-part\[data-seg\] \{[^}]*container-type: inline-size/u);
    // The name is one em tall (the second line goes under it at every text size); where the words begin with a list, a table or a heading it does not float at all.
    expect(css).toMatch(/\.fy-ask-part__box \.fy-ask-part__head \{[^}]*height: 1em/u);
    expect(css).toMatch(
      /:has\(\.fy-ask-part__prose :is\(ul, ol, table, pre, h1[^)]*\):first-child\)\s*\.fy-ask-part__head \{\s*float: none/u,
    );
    expect(css).toMatch(/\.fy-ask-parts,\s*\[data-ask-why\] \{\s*gap: 8px/u);
  });

  for (const mode of ['light', 'dark'] as const)
    for (const each of SEGMENTS)
      it(`${each.name}: its name reads 4.5 : 1 on its ground (${mode}, every palette)`, () => {
        for (const entry of PALETTES) {
          const map = mapOf(mode, entry.id);
          map.set('seg-ink', `color-mix(in srgb, var(${each.token}) ${INK}%, var(--fg))`);
          map.set('seg-ground', `color-mix(in srgb, var(${each.token}) ${GROUND}%, var(--surface))`);
          const ink = resolveColour(map, 'seg-ink');
          const ground = resolveColour(map, 'seg-ground');
          const page = resolveColour(map, 'bg');
          if (!ink.ok || !ground.ok || !page.ok) throw new Error(JSON.stringify({ ink, ground, page }));
          expect(ratioOf(ink.colour, ground.colour, page.colour), `${entry.id}`).toBeGreaterThanOrEqual(4.5);
        }
      });
});
