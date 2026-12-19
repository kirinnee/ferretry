import { describe, expect, test } from 'bun:test';
import {
  CAPABILITY_NAMES,
  cap,
  DEFAULT_CAPABILITY_GRANTS,
  FULL_DEVICE_GRANTS,
  GateConfigSchema,
  LIMITED_DEVICE_GRANTS,
  ReadCapabilityGrantsSchema,
  StoredCapabilityGrantsSchema,
} from '../../../../contract/index.ts';
import { decideCapability, demandNeedsStepUp, intersectGrants } from '../../../../daemon/lib/api/capability.ts';

/** W7: the `device` capability (view / drive a phone screen; configure = manage workers' phones). */
const governed = { grants: DEFAULT_CAPABILITY_GRANTS, governed: true, hostLocal: false, stepUp: false } as const;
const unlocked = { ...governed, stepUp: true } as const;

describe('the device capability', () => {
  test('is one of the closed capability names, and a full device holds it on both axes', () => {
    expect(CAPABILITY_NAMES).toContain('device');
    expect(FULL_DEVICE_GRANTS.device).toEqual({ use: true, configure: true });
  });

  test('a limited device lacks it on both axes (fleet.use only)', () => {
    expect(LIMITED_DEVICE_GRANTS.device).toEqual({ use: false, configure: false });
    expect(intersectGrants(DEFAULT_CAPABILITY_GRANTS, LIMITED_DEVICE_GRANTS).device).toEqual({
      use: false,
      configure: false,
    });
    expect(decideCapability(cap('device', 'use'), { ...unlocked, device: LIMITED_DEVICE_GRANTS })).toEqual({
      allowed: false,
      refusal: 'device-not-granted',
    });
  });

  test('the unlock guards device.use, as it guards terminal.use and browser.use', () => {
    expect(demandNeedsStepUp(cap('device', 'use'))).toBe(true);
    expect(demandNeedsStepUp(cap('device', 'configure'))).toBe(true);
    expect(decideCapability(cap('device', 'use'), governed)).toEqual({ allowed: false, refusal: 'step-up-required' });
    expect(decideCapability(cap('device', 'use'), unlocked)).toEqual({
      allowed: true,
      refusal: 'granted',
      steppedUp: true,
    });
  });

  test('the daemon-wide half narrows it, and no unlock buys it back', () => {
    const off = { ...DEFAULT_CAPABILITY_GRANTS, device: { use: false, configure: false } };
    expect(decideCapability(cap('device', 'use'), { ...unlocked, grants: off })).toEqual({
      allowed: false,
      refusal: 'not-granted',
    });
    // Narrowing device leaves every other capability alone.
    expect(decideCapability(cap('fleet', 'use'), { ...unlocked, grants: off }).allowed).toBe(true);
  });

  test('effective = daemon-wide AND the device record, per axis', () => {
    const wide = { ...DEFAULT_CAPABILITY_GRANTS, device: { use: true, configure: false } };
    const own = { ...FULL_DEVICE_GRANTS, device: { use: false, configure: true } };
    expect(intersectGrants(wide, own).device).toEqual({ use: false, configure: false });
    expect(intersectGrants(wide, FULL_DEVICE_GRANTS).device).toEqual({ use: true, configure: false });
  });

  test('gate.yaml: silence reads as the product default, a misspelling is refused', () => {
    expect(GateConfigSchema.parse({}).grants.device).toEqual({ use: true, configure: true });
    expect(GateConfigSchema.parse({ grants: { device: { use: false } } }).grants.device).toEqual({
      use: false,
      configure: true,
    });
    expect(GateConfigSchema.safeParse({ grants: { devices: { use: true } } }).success).toBe(false);
  });
});

describe('an unknown capability still fails closed (an older and a newer build)', () => {
  test('a decision on a name this build lacks is undetermined, never granted', () => {
    expect(decideCapability({ capability: 'phone' as never, axis: 'use' }, unlocked)).toEqual({
      allowed: false,
      refusal: 'undetermined',
    });
  });

  test('a stored record written before `device` reads it OFF; a key this build lacks refuses the document', () => {
    const { device: _omitted, ...before } = FULL_DEVICE_GRANTS;
    expect(StoredCapabilityGrantsSchema.parse(before).device).toEqual({ use: false, configure: false });
    expect(
      StoredCapabilityGrantsSchema.safeParse({ ...FULL_DEVICE_GRANTS, phone: { use: true, configure: true } }).success,
    ).toBe(false);
  });

  test('a client reading an older daemon sees device OFF; reading a newer one drops the key it does not know', () => {
    const { device: _omitted, ...older } = FULL_DEVICE_GRANTS;
    expect(ReadCapabilityGrantsSchema.parse(older).device).toEqual({ use: false, configure: false });
    expect(
      Object.keys(ReadCapabilityGrantsSchema.parse({ ...FULL_DEVICE_GRANTS, phone: { use: true, configure: true } })),
    ).not.toContain('phone');
  });
});
