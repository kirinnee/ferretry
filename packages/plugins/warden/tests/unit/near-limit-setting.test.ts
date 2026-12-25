import { describe, expect, it } from 'bun:test';
import { wardenConfigPatchFrom } from '../../app/features/warden/warden-settings-model.ts';
import {
  effectiveWardenConfig,
  WardenConfigViewSchema,
  WardenFileSchema,
  WardenStatusViewSchema,
  wardenLoosens,
} from '../../contract/wire.ts';

/**
 * `autoMove.nearLimitPercent`: how full a login may get before its idle ferrets are moved off it (the owner's 95 % wish). The number is the
 * owner's setting: the default, the range the schema and the form both hold it to, and which direction is held for the owner. The rule that
 * USES it (the move at turn end) has its own rows beside the move.
 */
const was = (percent: number | undefined) => ({ autoMove: percent === undefined ? {} : { nearLimitPercent: percent } });

describe('autoMove.nearLimitPercent: the setting', () => {
  it('should be 95 for a machine that never named it, and be named by the schema the file is read with', () => {
    expect(effectiveWardenConfig({}).autoMove.nearLimitPercent).toBe(95);
    expect(WardenFileSchema.safeParse({ autoMove: { nearLimitPercent: 95 } }).success).toBe(true);
  });

  it('should take 50 to 100 and refuse anything else, so a typo is never read as a move', () => {
    for (const ok of [50, 80, 95, 99, 100]) expect(WardenFileSchema.safeParse(was(ok)).success, String(ok)).toBe(true);
    for (const bad of [0, 49, 40, 101, 94.5, Number.NaN])
      expect(WardenFileSchema.safeParse(was(bad)).success, String(bad)).toBe(false);
    expect(WardenFileSchema.safeParse({ autoMove: { nearLimitPercent: '95' } }).success).toBe(false);
  });

  it('should open the Warden page on the answer of a machine that predates the number: the default stands, nothing is written', () => {
    const live = effectiveWardenConfig({});
    const { nearLimitPercent: _omitted, ...autoMove } = live.autoMove;
    const answer = { config: { ...live, autoMove }, accounts: [], warnings: [] };
    const view = WardenConfigViewSchema.parse(answer);
    expect(view.config.autoMove.nearLimitPercent).toBe(95);
    // The status view holds the same config and reads it the same way.
    expect(WardenStatusViewSchema.shape.config.parse(answer.config).autoMove.nearLimitPercent).toBe(95);
    // A machine that does send it keeps its own number.
    const sent = WardenConfigViewSchema.parse({
      ...answer,
      config: { ...live, autoMove: { ...live.autoMove, nearLimitPercent: 80 } },
    });
    expect(sent.config.autoMove.nearLimitPercent).toBe(80);
    // And the page still saves nothing of it.
    expect(
      JSON.stringify(
        wardenConfigPatchFrom(view.config, {
          ...view.config,
          autoMove: { ...view.config.autoMove, maxMovesPerHour: 3 },
        }),
      ),
    ).not.toContain('nearLimitPercent');
  });

  it('should never be written by a save of the form: saving any other field leaves the key out of warden.yaml', () => {
    const base = effectiveWardenConfig({});
    const saved = wardenConfigPatchFrom(base, { ...base, autoMove: { ...base.autoMove, maxMovesPerHour: 7 } });
    expect(saved).toEqual({ autoMove: { maxMovesPerHour: 7 } });
    expect(JSON.stringify(saved)).not.toContain('nearLimitPercent');
    // Even a form state that carries another number for it writes nothing of it.
    const odd = wardenConfigPatchFrom(base, {
      ...base,
      autoMove: { ...base.autoMove, nearLimitPercent: 80, maxMovesPerHour: 7 },
    });
    expect(odd).toEqual({ autoMove: { maxMovesPerHour: 7 } });
    expect(wardenConfigPatchFrom(base, { ...base, autoMove: { ...base.autoMove, nearLimitPercent: 80 } })).toEqual({});
  });
});

describe('autoMove.nearLimitPercent: what waits for the owner', () => {
  it('should hold a LOWER number (earlier moves, more of them), in words with both numbers', () => {
    expect(wardenLoosens(was(undefined), was(80))).toEqual([
      'A ferret is moved off a login once it is 80% used (was 95%)',
    ]);
    expect(wardenLoosens(was(99), was(50))).toEqual(['A ferret is moved off a login once it is 50% used (was 99%)']);
    expect(wardenLoosens(was(100), was(95))).toEqual(['A ferret is moved off a login once it is 95% used (was 100%)']);
  });

  it('should let a HIGHER number, 100 (off) and an unchanged one through without a question', () => {
    expect(wardenLoosens(was(undefined), was(99))).toEqual([]);
    expect(wardenLoosens(was(undefined), was(100))).toEqual([]);
    expect(wardenLoosens(was(80), was(95))).toEqual([]);
    expect(wardenLoosens(was(undefined), was(95))).toEqual([]);
    expect(wardenLoosens({}, {})).toEqual([]);
  });
});
