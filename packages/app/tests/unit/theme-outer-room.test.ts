/**
 * EACH STYLE DECLARES ITS OWN OUTER ROOM (owner, 22 Dec 2026: "each theme needs to describe its own space"). A hard shadow, a blur
 * and a focus ring paint beyond a box, and a box around it that cuts shaves them off. A style writes, beside its shadows, how far it
 * paints per side (`--room-control-*` for a button, chip or nav row; `--room-panel-*` for a card or bubble), and this test holds it to
 * what its OWN shadow and focus tokens draw (`tests/support/outer-room.ts` says how that is measured: soft shadows by half their blur).
 * A new style that forgets, or a shadow that grows past its declaration, fails here by name, per side, in light and dark.
 *
 * Static, like `theme-render-contract.test.ts`: the desktop baseline (an `@media` block is skipped), and a value it cannot read is a
 * FAILURE to measure, never a pass. What a tilt or a drop-shadow draws is the browser check's (`outer-room.visual.test.ts`).
 */
import { describe, expect, it } from 'bun:test';
import { PALETTES, STYLES } from '../../src/theme/catalog.ts';
import { readPaletteCss, readStyleFile, readStylePackCss } from '../../src/testing/theme-css.ts';
import { hoverLift, lengthPx, ringRoom, shadowRoom, SIDES, widest } from '../support/outer-room.ts';
import { drawnRoom, type RoomKind } from '../support/outer-room-tokens.ts';
import { resolveToken, tokenMap, type ThemeMode } from '../support/theme-tokens.ts';

const MODES: readonly ThemeMode[] = ['light', 'dark'];
const KINDS: readonly RoomKind[] = ['control', 'panel'];
const baseStyle = readStyleFile('tokens/base-style.css');
const basePalette = readStyleFile('tokens/base-palette.css');
const palette = (PALETTES[0] as { readonly id: string }).id;

const mapOf = (style: string, mode: ThemeMode): ReadonlyMap<string, string> =>
  tokenMap(
    { baseStyle, basePalette, palette: readPaletteCss(palette), style: readStylePackCss(style) },
    { mode, palette, style },
  );

describe('measuring what a shadow and a ring draw outside the box', () => {
  it('reads px lengths and calc()', () => {
    expect(lengthPx('3px')).toBe(3);
    expect(lengthPx('0')).toBe(0);
    expect(lengthPx('-2.5px')).toBe(-2.5);
    expect(lengthPx('calc(-1 * 3px)')).toBe(-3);
    expect(lengthPx('calc(2px + (4px - 1px) * 2)')).toBe(8);
    expect(lengthPx('calc(8px / 2)')).toBe(4);
    for (const bad of ['', '2em', 'var(--x)', 'calc(2px +)', 'calc((2px)', '2px 3px', 'calc(1px / 0)'])
      expect(lengthPx(bad)).toBeUndefined();
  });

  it('counts a hard shadow in full on the sides it falls on, and nothing on the others', () => {
    expect(shadowRoom('3px 3px 0 #000')).toEqual({ ok: true, room: { top: 0, right: 3, bottom: 3, left: 0 } });
    expect(shadowRoom('4px 3px 0 0 #000')).toEqual({ ok: true, room: { top: 0, right: 4, bottom: 3, left: 0 } });
  });

  it('counts a soft shadow by its offset, spread and HALF its blur, and a negative spread pulls it in', () => {
    expect(shadowRoom('0 4px 14px rgb(0 0 0 / 0.4)')).toEqual({
      ok: true,
      room: { top: 3, right: 7, bottom: 11, left: 7 },
    });
    expect(shadowRoom('0 10px 20px -10px #000')).toEqual({ ok: true, room: { top: 0, right: 0, bottom: 10, left: 0 } });
    expect(shadowRoom('0 0 0 1px #000')).toEqual({ ok: true, room: { top: 1, right: 1, bottom: 1, left: 1 } });
  });

  it('takes the widest layer, skips an inset one, and reads a colour with commas inside', () => {
    expect(
      shadowRoom(
        'inset 0 1px 0 color-mix(in srgb, #fff 8%, transparent), 6px 6px 0 #000, -2px -2px 0 rgba(0, 0, 0, 0.5)',
      ),
    ).toEqual({ ok: true, room: { top: 2, right: 6, bottom: 6, left: 2 } });
    expect(shadowRoom('none')).toEqual({ ok: true, room: { top: 0, right: 0, bottom: 0, left: 0 } });
    expect(shadowRoom('inset 3px 3px 0 #000')).toEqual({ ok: true, room: { top: 0, right: 0, bottom: 0, left: 0 } });
  });

  it('says so when it cannot read a shadow, never guesses', () => {
    expect(shadowRoom('3px #000').ok).toBe(false);
    expect(shadowRoom('1px 2px 3px 4px 5px #000').ok).toBe(false);
    expect(shadowRoom('2em 2em 0 #000').ok).toBe(false);
    expect(shadowRoom('1px 1px -2px #000').ok).toBe(false);
  });

  it('counts a focus ring by its width plus a positive offset, and a negative offset draws inside', () => {
    expect(ringRoom('2px', '2px')).toEqual({ ok: true, room: { top: 4, right: 4, bottom: 4, left: 4 } });
    expect(ringRoom('3px', 'calc(-1 * 3px)')).toEqual({ ok: true, room: { top: 0, right: 0, bottom: 0, left: 0 } });
    expect(ringRoom('thick', '2px').ok).toBe(false);
  });

  it('reads a hover that lifts a box up and left, per kind of box, and ignores a rule without :hover', () => {
    const css = `
      .kt-btn:hover { translate: -2px -2px; box-shadow: none; }
      .fy-cc__card:not([aria-disabled='true']):hover { transform: translate(-3px, 1px); }
      .kt-btn:active { translate: -9px -9px; }
      /* .kt-btn:hover { translate: -7px -7px; } */
      .kt-btn:hover { color: red; }
    `;
    expect(hoverLift(css)).toEqual({
      control: { top: 2, right: 0, bottom: 0, left: 2 },
      panel: { top: 0, right: 0, bottom: 0, left: 3 },
    });
  });

  it('takes the widest of several rooms side by side', () => {
    expect(
      widest([
        { top: 1, right: 5, bottom: 2, left: 0 },
        { top: 3, right: 1, bottom: 0, left: 4 },
      ]),
    ).toEqual({
      top: 3,
      right: 5,
      bottom: 2,
      left: 4,
    });
    expect(widest([])).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
  });
});

describe('every style declares its outer room, and it holds what the style draws', () => {
  it('has a style catalogue to hold', () => {
    expect(STYLES.length).toBeGreaterThanOrEqual(18);
  });

  it('starts every room at 0px in the base, so a style that says nothing claims nothing', () => {
    const base = tokenMap(
      { baseStyle, basePalette: '', palette: '', style: '' },
      { mode: 'light', palette, style: 'neo' },
    );
    for (const kind of KINDS)
      for (const side of SIDES) expect(resolveToken(base, `room-${kind}-${side}`)).toEqual({ ok: true, value: '0px' });
  });

  for (const style of STYLES) {
    it(`${style.id} writes all eight room tokens in its own style.css`, () => {
      const css = readStylePackCss(style.id);
      const missing = KINDS.flatMap(kind => SIDES.map(side => `--room-${kind}-${side}`)).filter(
        name => !new RegExp(`${name}:\\s*\\d+(\\.\\d+)?px;`, 'u').test(css),
      );
      expect(missing).toEqual([]);
    });

    for (const mode of MODES) {
      it(`${style.id} (${mode}): the declared room is not smaller than what it draws`, () => {
        const map = mapOf(style.id, mode);
        const problems: string[] = [];
        for (const kind of KINDS) {
          const drawn = drawnRoom(map, kind, readStylePackCss(style.id));
          if (!drawn.ok) {
            problems.push(`${kind}: cannot measure (${drawn.reason})`);
            continue;
          }
          for (const side of SIDES) {
            const declared = resolveToken(map, `room-${kind}-${side}`);
            const px = declared.ok ? lengthPx(declared.value) : undefined;
            if (px === undefined) problems.push(`--room-${kind}-${side}: not a px length`);
            else if (px < drawn.room[side])
              problems.push(
                `--room-${kind}-${side} is ${px}px but ${style.id} draws ${drawn.room[side]}px beyond a ${kind}`,
              );
          }
        }
        expect(problems).toEqual([]);
      });
    }
  }
});
