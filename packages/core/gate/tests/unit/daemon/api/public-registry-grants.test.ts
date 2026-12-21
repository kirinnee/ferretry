import { describe, expect, test } from 'bun:test';
import {
  cap,
  DEFAULT_CAPABILITY_GRANTS,
  DEFAULT_GATE_CONFIG,
  DEFAULT_GATE_SECURITY,
  STEP_UP_ACTS,
} from '../../../../contract/index.ts';
import { admit, descriptor, world } from '../support.ts';

const subject = { deviceId: 'phone', appSession: 's-phone' };
const grants = (sharing: { use: boolean; configure: boolean }) => ({
  ...DEFAULT_GATE_CONFIG,
  grants: { ...DEFAULT_CAPABILITY_GRANTS, sharing },
});
// Making a registry public is the route `PUT /v1/registries/:id/visibility`: a person's, `sharing.configure`.
const visibility = descriptor({ caller: 'person', method: 'PUT', capability: cap('sharing', 'configure') });

describe('making a registry public asks for sharing.configure, never only sharing.use', () => {
  test('a device that holds sharing.use alone is refused', () => {
    const w = world({ policy: grants({ use: true, configure: false }) });
    w.enrol('phone');
    expect(admit(w, visibility, { device: 'phone' }).outcome).toBe('403 grant_not_granted');
  });

  test('a device that holds sharing.configure is admitted, and its passkey proof for the act is claimed once', () => {
    const w = world({ policy: grants({ use: true, configure: true }) });
    w.enrol('phone');
    const { decision } = admit(w, visibility, { device: 'phone' });
    expect(decision.outcome).toBe('admitted');
    if (decision.outcome !== 'admitted') return;
    expect(decision.standing.claimFreshStepUp?.(STEP_UP_ACTS.publishRegistry)).toBe(false);
    w.stepUps.grant(subject, true, STEP_UP_ACTS.publishRegistry);
    const fresh = admit(w, visibility, { device: 'phone' }).decision;
    if (fresh.outcome !== 'admitted') throw new Error('expected admitted');
    expect(fresh.standing.claimFreshStepUp?.(STEP_UP_ACTS.publishRegistry)).toBe(true);
    expect(fresh.standing.claimFreshStepUp?.(STEP_UP_ACTS.publishRegistry)).toBe(false);
  });

  test('another act’s proof does not buy it', () => {
    const w = world({ policy: grants({ use: true, configure: true }) });
    w.enrol('phone');
    w.stepUps.grant(subject, true, STEP_UP_ACTS.shareRegistry);
    const { decision } = admit(w, visibility, { device: 'phone' });
    if (decision.outcome !== 'admitted') throw new Error('expected admitted');
    expect(decision.standing.claimFreshStepUp?.(STEP_UP_ACTS.publishRegistry)).toBe(false);
  });

  test('copying the public link stays sharing.use, so a use-only device may still copy it', () => {
    const w = world({ policy: grants({ use: true, configure: false }) });
    w.enrol('phone');
    expect(
      admit(w, descriptor({ caller: 'person', capability: cap('sharing', 'use') }), { device: 'phone' }).outcome,
    ).toBe('admitted');
  });

  test('with per-act step-up on, a device with the grant still needs its unlock or proof', () => {
    const w = world({
      policy: {
        ...grants({ use: true, configure: true }),
        security: { ...DEFAULT_GATE_SECURITY, stepUpOnActions: true },
      },
    });
    w.enrol('phone');
    expect(admit(w, visibility, { device: 'phone' }).outcome).toBe('403 grant_step_up_required');
  });
});
