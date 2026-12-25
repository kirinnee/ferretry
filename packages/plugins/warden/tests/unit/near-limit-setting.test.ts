import { describe, expect, it } from 'bun:test';
import { WARDEN_FORM_LIMITS, wardenFormErrors } from '../../app/features/warden/warden-settings-model.ts';
import { WARDEN_AUTO_MOVE_NEAR_RANGE } from '../../app/wire.ts';
import { effectiveWardenConfig, WardenFileSchema, wardenLoosens } from '../../contract/wire.ts';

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

  it('should be the same range in the form and in the daemon, and the form refuses what the daemon would', () => {
    expect(WARDEN_AUTO_MOVE_NEAR_RANGE).toEqual({ min: 50, max: 100 });
    expect(WARDEN_FORM_LIMITS.nearLimitPercent).toEqual({ min: 50, max: 100 });
    const config = effectiveWardenConfig({});
    const set = (nearLimitPercent: number) =>
      wardenFormErrors({ ...config, autoMove: { ...config.autoMove, nearLimitPercent } });
    expect(set(95)).toEqual({});
    expect(set(100)).toEqual({});
    expect(set(50)).toEqual({});
    expect(set(49)).toEqual({ nearLimitPercent: '50 to 100 percent.' });
    expect(set(Number.NaN)).toEqual({ nearLimitPercent: '50 to 100 percent.' });
    // Moving off is switched off: its numbers are not checked, as the others.
    expect(
      wardenFormErrors({ ...config, autoMove: { ...config.autoMove, enabled: false, nearLimitPercent: 10 } }),
    ).toEqual({});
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
