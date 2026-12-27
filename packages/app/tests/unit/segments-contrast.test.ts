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
const GROUND = mixOf(/--card-ground:\s*color-mix\(in srgb, var\(--seg\) (\d+)%, var\(--surface\)\);\s*--card-edge/u);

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

  it('draws a card with its own ground and a border all round, no stripe at the left; the name over the words, in a 248 px column from 640 px of the card', () => {
    expect(css).toMatch(
      /\.fy-ask-part\[data-seg\],\s*\.fy-ask-need\[data-seg\] \{[^}]*container-type: inline-size[^}]*border: 1px solid[^}]*border-radius: 14px/u,
    );
    // The cards' own rules have no left edge (a small fold triangle further up the sheet may).
    expect(css.slice(css.indexOf('THE CARDS'))).not.toMatch(/border-inline-start/u);
    expect(css).toMatch(/grid-template-columns: 248px minmax\(0, 1fr\)/u);
    expect(css).toMatch(/\.fy-ask-parts,\s*\[data-ask-why\] \{\s*gap: 12px/u);
    // The grounds counted in the drawing: dark 14 / need 17 / choices 8; light 9 / need 8 in the warning ground / choices the warning ground 45 %.
    expect(css).toMatch(/--card-ground: color-mix\(in srgb, var\(--seg\) 14%, var\(--surface\)\)/u);
    expect(css).toMatch(
      /data-seg='need'\] \{[^}]*--card-ground: color-mix\(in srgb, var\(--seg\) 17%, var\(--surface\)\)/u,
    );
    expect(css).toMatch(
      /data-seg='choices'\] \{[^}]*--card-ground: color-mix\(in srgb, var\(--seg\) 8%, var\(--surface\)\)/u,
    );
    expect(css).toMatch(/--card-ground: color-mix\(in srgb, var\(--seg\) 9%, var\(--surface\)\)/u);
    expect(css).toMatch(/--card-ground: color-mix\(in srgb, var\(--seg\) 8%, var\(--warn-bg\)\)/u);
    expect(css).toMatch(/--card-ground: color-mix\(in srgb, var\(--warn-bg\) 45%, var\(--surface\)\)/u);
  });

  /** The ground a card has in a mode, as the sheet says it. */
  const groundOf = (token: string, id: string, mode: ThemeMode): string => {
    if (mode === 'dark') {
      const pct = id === 'need' ? 17 : id === 'choices' ? 8 : GROUND;
      return `color-mix(in srgb, var(${token}) ${pct}%, var(--surface))`;
    }
    if (id === 'need') return `color-mix(in srgb, var(${token}) 8%, var(--warn-bg))`;
    if (id === 'choices') return 'color-mix(in srgb, var(--warn-bg) 45%, var(--surface))';
    return `color-mix(in srgb, var(${token}) 9%, var(--surface))`;
  };

  for (const mode of ['light', 'dark'] as const)
    for (const each of SEGMENTS)
      it(`${each.name}: its name reads 4.5 : 1 on its ground (${mode}, every palette)`, () => {
        for (const entry of PALETTES) {
          const map = mapOf(mode, entry.id);
          map.set('seg-ink', `color-mix(in srgb, var(${each.token}) ${INK}%, var(--fg))`);
          map.set('seg-ground', groundOf(each.token, each.id, mode));
          const ink = resolveColour(map, 'seg-ink');
          const ground = resolveColour(map, 'seg-ground');
          const page = resolveColour(map, 'bg');
          if (!ink.ok || !ground.ok || !page.ok) throw new Error(JSON.stringify({ ink, ground, page }));
          expect(ratioOf(ink.colour, ground.colour, page.colour), `${entry.id}`).toBeGreaterThanOrEqual(4.5);
        }
      });
});
