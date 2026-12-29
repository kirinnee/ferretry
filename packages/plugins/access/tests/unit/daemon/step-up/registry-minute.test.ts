import { describe, expect, it } from 'bun:test';
import { STEP_UP_ACTS, STEP_UP_ACTS_ALWAYS_ASK, stepUpRidesMinute } from '@ferretry/core-gate/contract';
import { APP_SESSION_GRACE_MS, StepUpRegistry } from '../../../../daemon/lib/step-up/registry.ts';

/**
 * ONE PASSKEY COVERS THE NEXT MINUTE (owner order 2026-12-28, point 170). The registry remembers when each copy of the app last proved a
 * TRUE passkey and answers whether that stands in for the proof of an act: for the window in force, never for an act that always asks,
 * only on that device and copy, and never past a revoke, a closed copy, a clock that went back or a daemon that slept.
 */
const MIN = 60_000;
const phone = { deviceId: 'fy_device_id_phone', appSession: 'copy-a' } as const;
const phoneTab2 = { deviceId: 'fy_device_id_phone', appSession: 'copy-b' } as const;
const laptop = { deviceId: 'fy_device_id_laptop', appSession: 'copy-a' } as const;

const world = (minutes = 1) => {
  const clock = { at: 1_000_000_000_000 };
  const window = { minutes };
  const registry = new StepUpRegistry({ nowMs: () => clock.at }, () => window.minutes);
  return { clock, window, registry };
};

describe('the minute of a passkey', () => {
  it('covers a rider act for the window after a passkey, and not a moment after', () => {
    const { clock, registry } = world(1);
    registry.open(phone);
    registry.touchMinute(phone, clock.at);
    expect(registry.minuteCovers(phone, clock.at + 1, STEP_UP_ACTS.approveConnector)).toBe(true);
    expect(registry.minuteCovers(phone, clock.at + MIN - 1, STEP_UP_ACTS.approveConnector)).toBe(true);
    expect(registry.minuteCovers(phone, clock.at + MIN, STEP_UP_ACTS.approveConnector)).toBe(false);
  });

  it('is never extended by an act that rode it, and starts again at a new passkey', () => {
    const { clock, registry } = world(1);
    registry.open(phone);
    registry.touchMinute(phone, clock.at);
    clock.at += 50_000;
    expect(registry.minuteCovers(phone, clock.at, STEP_UP_ACTS.approveConnector)).toBe(true);
    clock.at += 20_000; // 70 s after the passkey: the act at 50 s did not renew it
    expect(registry.minuteCovers(phone, clock.at, STEP_UP_ACTS.approveConnector)).toBe(false);
    registry.touchMinute(phone, clock.at);
    clock.at += 59_000;
    expect(registry.minuteCovers(phone, clock.at, STEP_UP_ACTS.approveConnector)).toBe(true);
  });

  it('holds nothing before any passkey, at a window of 0, or for another device or copy', () => {
    const { clock, window, registry } = world(5);
    registry.open(phone);
    registry.open(phoneTab2);
    registry.open(laptop);
    expect(registry.minuteCovers(phone, clock.at, STEP_UP_ACTS.approveConnector)).toBe(false);
    registry.touchMinute(phone, clock.at);
    expect(registry.minuteCovers(phoneTab2, clock.at, STEP_UP_ACTS.approveConnector)).toBe(false);
    expect(registry.minuteCovers(laptop, clock.at, STEP_UP_ACTS.approveConnector)).toBe(false);
    window.minutes = 0;
    expect(registry.minuteCovers(phone, clock.at, STEP_UP_ACTS.approveConnector)).toBe(false);
  });

  it('reads the window at every question: shortened at once, and 5 and 15 minutes hold', () => {
    const { clock, window, registry } = world(15);
    registry.open(phone);
    registry.touchMinute(phone, clock.at);
    clock.at += 14 * MIN;
    expect(registry.minuteCovers(phone, clock.at, STEP_UP_ACTS.approveConnector)).toBe(true);
    window.minutes = 5;
    expect(registry.minuteCovers(phone, clock.at, STEP_UP_ACTS.approveConnector)).toBe(false);
  });

  it('never covers an act that always asks', () => {
    const { clock, registry } = world(15);
    registry.open(phone);
    registry.touchMinute(phone, clock.at);
    for (const act of STEP_UP_ACTS_ALWAYS_ASK) {
      expect(stepUpRidesMinute(act)).toBe(false);
      expect(registry.minuteCovers(phone, clock.at, act)).toBe(false);
    }
    // the list is the one Kirin's order names: a new device or more, the security loosening, a secret shown or sent away, a standing rule
    expect([...STEP_UP_ACTS_ALWAYS_ASK].sort()).toEqual(
      [
        STEP_UP_ACTS.addDevice,
        STEP_UP_ACTS.registerWorker,
        STEP_UP_ACTS.widenDevice,
        STEP_UP_ACTS.loosenSecurity,
        STEP_UP_ACTS.revealValue,
        STEP_UP_ACTS.exportAccounts,
        STEP_UP_ACTS.copyAccounts,
        STEP_UP_ACTS.cloneSecrets,
        STEP_UP_ACTS.approveSignInRule,
      ].sort(),
    );
    for (const act of [
      STEP_UP_ACTS.loosenConfig,
      STEP_UP_ACTS.enableAgentControl,
      STEP_UP_ACTS.showTerminals,
      STEP_UP_ACTS.approvePlugin,
    ])
      expect(registry.minuteCovers(phone, clock.at, act)).toBe(true);
  });

  it('ends with a revoke, a closed copy, a clock that went back and a daemon that slept', () => {
    const { clock, registry } = world(15);
    const close = registry.open(phone);
    registry.touchMinute(phone, clock.at);
    clock.at -= 1;
    expect(registry.minuteCovers(phone, clock.at, STEP_UP_ACTS.approveConnector)).toBe(false); // the clock went back
    clock.at += 1 + 16 * MIN;
    expect(registry.minuteCovers(phone, clock.at, STEP_UP_ACTS.approveConnector)).toBe(false); // asleep past the window
    clock.at += 0;
    registry.open(laptop);
    registry.touchMinute(laptop, clock.at);
    registry.forgetDevice(laptop.deviceId);
    expect(registry.minuteCovers(laptop, clock.at, STEP_UP_ACTS.approveConnector)).toBe(false); // revoked
    registry.touchMinute(phone, clock.at);
    close();
    clock.at += APP_SESSION_GRACE_MS + 1;
    expect(registry.minuteCovers(phone, clock.at, STEP_UP_ACTS.approveConnector)).toBe(false); // the page closed
    registry.open(phone); // a new life of the same id holds nothing of the old
    expect(registry.minuteCovers(phone, clock.at, STEP_UP_ACTS.approveConnector)).toBe(false);
  });

  it('forgetMinute (a lock) ends it at once on every copy of that device and no other', () => {
    const { clock, registry } = world(15);
    for (const copy of [phone, phoneTab2, laptop]) {
      registry.open(copy);
      registry.touchMinute(copy, clock.at);
    }
    registry.forgetMinute(phone.deviceId);
    expect(registry.minuteCovers(phone, clock.at, STEP_UP_ACTS.approveConnector)).toBe(false);
    expect(registry.minuteCovers(phoneTab2, clock.at, STEP_UP_ACTS.approveConnector)).toBe(false);
    expect(registry.minuteCovers(laptop, clock.at, STEP_UP_ACTS.approveConnector)).toBe(true);
  });
});
