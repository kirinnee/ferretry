/**
 * Admission of `PUT /v1/registries/:id/visibility`, through the REAL Gate and the route the Registry manifest declares:
 * making a registry public asks `sharing.configure`, and the one-use `publish-registry` passkey proof is demanded of
 * EVERY caller — the host's admin token, a ferret's credential and a governed device alike. Only a governed device that
 * proved it is admitted, and the proof it holds is claimable once. (What the handler does with the claim is the
 * Registry plugin's own test.)
 */
import { describe, expect, it } from 'bun:test';
import {
  CAPABILITIES,
  DEFAULT_CAPABILITY_GRANTS,
  DEFAULT_GATE_CONFIG,
  STEP_UP_ACTS,
} from '@ferretry/core-gate/contract';
import { admit, ADMIN, declaredRoute, FERRET_TOKEN, local, world } from './support.ts';

const KEY = 'PUT /v1/registries/:id/visibility';
const subject = { deviceId: 'phone', appSession: 's-phone' };

function rig(sharing = { use: true, configure: true }) {
  const w = world({
    policy: { ...DEFAULT_GATE_CONFIG, grants: { ...DEFAULT_CAPABILITY_GRANTS, sharing } },
  });
  w.enrol('phone');
  return w;
}

describe('admission of making a registry public', () => {
  it('the declared route asks sharing.configure', async () => {
    const declared = await declaredRoute(KEY);
    expect(declared.capability).toEqual({ capability: CAPABILITIES.sharing, axis: 'configure' });
  });

  it('the host admin token over loopback is admitted with no proof to claim', async () => {
    const w = rig();
    const { decision } = admit(w, await declaredRoute(KEY), { bearer: ADMIN, arrival: local() });
    if (decision.outcome !== 'admitted') throw new Error('the host admin token was refused');
    expect(decision.standing.claimFreshStepUp?.(STEP_UP_ACTS.publishRegistry) ?? false).toBe(false);
  });

  it('a ferret credential is refused', async () => {
    const { outcome } = admit(rig(), await declaredRoute(KEY), { bearer: FERRET_TOKEN, arrival: local(true) });
    expect(outcome.startsWith('403')).toBe(true);
  });

  it('a device without sharing.configure is refused even holding the proof', async () => {
    const w = rig({ use: true, configure: false });
    w.stepUps.grant(subject, true, STEP_UP_ACTS.publishRegistry);
    const { outcome } = admit(w, await declaredRoute(KEY), { device: 'phone' });
    expect(outcome.startsWith('403')).toBe(true);
  });

  it('a device holding sharing.configure is admitted, and its fresh proof claims once', async () => {
    const w = rig();
    const route = await declaredRoute(KEY);
    w.stepUps.grant(subject, true, STEP_UP_ACTS.publishRegistry);
    const first = admit(w, route, { device: 'phone' });
    if (first.decision.outcome !== 'admitted') throw new Error(`refused: ${first.outcome}`);
    expect(first.decision.standing.claimFreshStepUp?.(STEP_UP_ACTS.publishRegistry)).toBe(true);
    expect(first.decision.standing.claimFreshStepUp?.(STEP_UP_ACTS.publishRegistry)).toBe(false);
  });

  it('a device with no fresh publish-registry proof has nothing to claim', async () => {
    const w = rig();
    const route = await declaredRoute(KEY);
    const bare = admit(w, route, { device: 'phone' });
    expect(bare.outcome).toBe('admitted');
    if (bare.decision.outcome !== 'admitted') return;
    expect(bare.decision.standing.claimFreshStepUp?.(STEP_UP_ACTS.publishRegistry) ?? false).toBe(false);
  });

  it('another act’s proof is not a publish-registry proof', async () => {
    const w = rig();
    w.stepUps.grant(subject, true, STEP_UP_ACTS.shareRegistry);
    const admitted = admit(w, await declaredRoute(KEY), { device: 'phone' });
    expect(admitted.outcome).toBe('admitted');
    if (admitted.decision.outcome !== 'admitted') return;
    expect(admitted.decision.standing.claimFreshStepUp?.(STEP_UP_ACTS.publishRegistry) ?? false).toBe(false);
  });
});
