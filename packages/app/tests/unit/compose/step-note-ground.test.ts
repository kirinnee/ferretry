import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PALETTES } from '../../../src/theme/catalog.ts';
import { readPaletteCss, readStyleFile, readStylePackCss } from '../../../src/testing/theme-css.ts';
import { ratioOf, resolveColour, tokenMap, type ThemeMode } from '../../support/theme-tokens.ts';

/**
 * THE MESSAGE ABOVE NEXT ON A PHONE: drawn over the page, so it always has a ground (the surface the frame stands on, a dialog's
 * own where it sets one); only in Paint it is a card like the choices, and only in the phone container.
 */
const read = (relative: string): string => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');
const frame = read('../../../src/compose/step-page-frame.css');
const paint = read('../../../src/theme/packs/style/paint/style.css');
const phone = '@container fy-spf (max-width: 599.98px) {';

const blockOf = (css: string, header: string): string => {
  const start = css.indexOf(header);
  expect(start, header).toBeGreaterThanOrEqual(0);
  const end = css.indexOf('\n  }', start);
  return css.slice(start, end);
};

describe('the note above Next on a phone', () => {
  test('lies over the page, grows upwards only, and its ground is the frame surface (never transparent)', () => {
    const note = blockOf(frame.slice(frame.indexOf(phone)), '.fy-spf__note {');
    expect(note).toContain('background: var(--spf-fill, var(--bg));');
    expect(note).toContain('position: absolute;');
    expect(note).toContain('bottom: 100%;');
    expect(note).not.toMatch(/\btop:/u);
  });

  test('in Paint only, in the phone container, it is a card like the choices', () => {
    const at = paint.indexOf(phone);
    expect(at).toBeGreaterThanOrEqual(0);
    const card = blockOf(paint.slice(at), "[data-style='paint'] .fy-spf__note");
    expect(card).toContain(":where(:not([data-swatch]:not([data-style='paint']) *))");
    expect(card).toContain('background: var(--surface-2);');
    expect(card).toContain('border: var(--stroke-panel) solid var(--border-strong);');
    expect(card).toContain('border-radius: var(--radius-panel);');
    // The text starts where a choice's text does: the row's inline padding.
    expect(card).toContain('padding: 10px max(14px, var(--pad-panel, 14px));');
    expect(card).not.toContain('position:');
    expect(card).not.toContain('bottom:');
  });
});

/**
 * The warning and error ink of a note (held, failed) now stands on the card's ground (`surface-2`), not on the page. The contract
 * promises these inks only on `surface`, so the pairs this card uses are read here: every palette, both modes, in Paint, 4.5:1.
 */
describe('the note ink on the Paint card ground', () => {
  const base = {
    baseStyle: readStyleFile('tokens/base-style.css'),
    basePalette: readStyleFile('tokens/base-palette.css'),
  };
  const modes: readonly ThemeMode[] = ['light', 'dark'];
  for (const ink of ['warn', 'err', 'muted'] as const)
    test(`${ink} on surface-2 is at least 4.5:1 in every palette and both modes`, () => {
      const misses: string[] = [];
      for (const palette of PALETTES)
        for (const mode of modes) {
          const map = tokenMap(
            { ...base, palette: readPaletteCss(palette.id), style: readStylePackCss('paint') },
            { mode, palette: palette.id, style: 'paint' },
          );
          const on = resolveColour(map, ink);
          const ground = resolveColour(map, 'surface-2');
          const page = resolveColour(map, 'bg');
          if (!on.ok || !ground.ok || !page.ok) {
            misses.push(`${palette.id} ${mode}: cannot be measured`);
            continue;
          }
          const ratio = ratioOf(on.colour, ground.colour, page.colour);
          if (ratio < 4.5) misses.push(`${palette.id} ${mode}: ${ratio.toFixed(2)}:1`);
        }
      expect(misses).toEqual([]);
    });
});
