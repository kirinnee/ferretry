import { describe, expect, test } from 'bun:test';
import { deviceMayStartFerrets, FULL_DEVICE_GRANTS } from '../../contract/index.ts';
import { governedDeviceStanding } from '../../contract/testing/index.ts';

/** The ONE rule for "may this caller's device start ferrets" (`fleet.configure`), shared by the Board's writes and the mark Asks stores. */
describe('deviceMayStartFerrets', () => {
  test('a governed device holding fleet.configure may', () => {
    expect(deviceMayStartFerrets(governedDeviceStanding('phone', { stepUp: true }).governance)).toBe(true);
  });

  test('a --limited device (fleet.use only) may not', () => {
    const limited = governedDeviceStanding('phone', {
      stepUp: true,
      grants: { ...FULL_DEVICE_GRANTS, fleet: { use: true, configure: false } },
    });
    expect(deviceMayStartFerrets(limited.governance)).toBe(false);
  });

  test('a caller Gate does not govern (the host) may', () => {
    expect(
      deviceMayStartFerrets({ governed: false, decide: () => ({ allowed: false, refusal: 'denied' as never }) }),
    ).toBe(true);
  });

  test('governance that is missing is NOT known: no yes and no no', () => {
    expect(deviceMayStartFerrets(undefined)).toBeUndefined();
  });
});
