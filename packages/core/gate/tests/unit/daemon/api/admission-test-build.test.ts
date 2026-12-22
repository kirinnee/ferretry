/**
 * A TEST BUILD ASKS NO PASSKEY (docs/grants.md, "Test builds"): with the compile-time fact on, a paired device counts as
 * unlocked and stepped up for every use and configure act, grants still narrow exactly as before, and each skipped act is
 * named in the audit log. With it off (every other build) the same device is asked, exactly as it always was.
 */
import { describe, expect, test } from 'bun:test';
import { PASSKEY_SKIPPED_REASON } from '@ferretry/kernel/contract';
import {
  AUDIT_KINDS,
  cap,
  DEFAULT_GATE_CONFIG,
  DEFAULT_GATE_SECURITY,
  FULL_DEVICE_GRANTS,
  LIMITED_DEVICE_GRANTS,
  STEP_UP_ACTS,
  openLooseningAct,
  STEP_UP_SUBJECTS,
  stepUpKeepsProof,
} from '../../../../contract/index.ts';
import { FailClosedStepUps } from '../../../../daemon/lib/step-up/witness.ts';
import { admit, descriptor, fleetConfigure, terminalUse, world } from '../support.ts';

/** What `fy-try up` seeds: the unlock off. Since owner ruling 2026-12-17 that alone asks nothing more per act. */
const tryGate = { ...DEFAULT_GATE_CONFIG, security: { ...DEFAULT_GATE_SECURITY, unlockOnOpen: false } };
const configureWrite = descriptor({
  method: 'PATCH',
  path: '/v1/config/host.yaml',
  capability: cap('fleet', 'configure'),
});
const terminalOpen = descriptor({ method: 'POST', path: '/v1/terminals', capability: cap('terminal', 'use') });

describe('define OFF: every other build keeps the passkey the owner asked for', () => {
  test("turning the unlock off is not a passkey on every act; the owner's per-act switch is", () => {
    const w = world({ policy: tryGate });
    w.enrol('phone', FULL_DEVICE_GRANTS, false);
    expect(admit(w, configureWrite, { device: 'phone' }).outcome).toBe('admitted');
    expect(admit(w, terminalOpen, { device: 'phone' }).outcome).toBe('admitted');
    w.policy = { ...tryGate, security: { ...tryGate.security, stepUpOnActions: true } };
    expect(admit(w, configureWrite, { device: 'phone' }).outcome).toBe('403 grant_step_up_required');
    expect(admit(w, terminalOpen, { device: 'phone' }).outcome).toBe('403 grant_step_up_required');
  });

  test('a machine that unlocks on opening still refuses a locked device', () => {
    const w = world();
    w.enrol('phone', FULL_DEVICE_GRANTS, false);
    expect(admit(w, terminalUse, { device: 'phone' }).outcome).toBe('401 unlock_required');
    expect(w.recorded).toEqual([]);
  });

  test('the witness of an ordinary build holds nothing and says no unlock is skipped', () => {
    const witness = new FailClosedStepUps(() => undefined);
    expect(witness.skipsPasskey).toBe(false);
    expect(witness.held({ deviceId: 'phone', appSession: 's' })).toBe(false);
    expect(witness.unlockRequired({ deviceId: 'phone', appSession: 's' })).toBe(true);
  });
});

describe('define ON: no ceremony is ever asked, and the skip is named', () => {
  test('use and configure are admitted for a locked device with no step-up held, whatever the unlock setting says', () => {
    for (const policy of [tryGate, DEFAULT_GATE_CONFIG]) {
      const w = world({ policy, skipsPasskey: true });
      w.enrol('phone', FULL_DEVICE_GRANTS, false);
      expect(admit(w, configureWrite, { device: 'phone' }).outcome).toBe('admitted');
      expect(admit(w, terminalOpen, { device: 'phone' }).outcome).toBe('admitted');
      expect(admit(w, fleetConfigure, { device: 'phone' }).outcome).toBe('admitted');
    }
  });

  test('a per-act confirmation the owner switched on is skipped too', () => {
    const w = world({
      policy: { ...DEFAULT_GATE_CONFIG, security: { ...DEFAULT_GATE_SECURITY, stepUpOnActions: true } },
      skipsPasskey: true,
    });
    w.enrol('phone', FULL_DEVICE_GRANTS, false);
    expect(admit(w, configureWrite, { device: 'phone' }).outcome).toBe('admitted');
  });

  test('the admitted act can claim its step-up, so a handler that takes it is satisfied', () => {
    const w = world({ policy: tryGate, skipsPasskey: true });
    w.enrol('phone', FULL_DEVICE_GRANTS, false);
    const { decision } = admit(w, configureWrite, { device: 'phone' });
    if (decision.outcome !== 'admitted') throw new Error('expected admitted');
    expect(decision.standing.claimStepUp?.()).toBe(true);
  });

  test('every skipped write is audited by name; a read is not', () => {
    const w = world({ policy: tryGate, skipsPasskey: true });
    w.enrol('phone', FULL_DEVICE_GRANTS, false);
    admit(w, configureWrite, { device: 'phone' });
    admit(w, descriptor({ capability: cap('fleet', 'configure') }), { device: 'phone' });
    expect(w.recorded).toHaveLength(1);
    expect(w.recorded[0]).toMatchObject({
      event: AUDIT_KINDS['step-up.skipped'],
      actor: { kind: 'device', deviceId: 'phone' },
      subject: 'fleet.configure',
      outcome: 'succeeded',
      detail: { reason: PASSKEY_SKIPPED_REASON, route: 'PATCH /v1/config/host.yaml' },
    });
    expect(JSON.stringify(w.recorded)).not.toMatch(/token|secret|challenge/u);
  });

  test('an audit log that cannot be written never stops the act: it is admitted either way', () => {
    const w = world({ policy: tryGate, skipsPasskey: true, auditFails: true });
    w.enrol('phone', FULL_DEVICE_GRANTS, false);
    expect(admit(w, configureWrite, { device: 'phone' }).outcome).toBe('admitted');
    expect(w.recorded).toEqual([]);
  });

  test('grants still narrow exactly as before: a limited device cannot configure or use a terminal', () => {
    const w = world({ policy: tryGate, skipsPasskey: true });
    w.enrol('limited', LIMITED_DEVICE_GRANTS, false);
    expect(admit(w, configureWrite, { device: 'limited' }).outcome).toBe('403 grant_device_not_granted');
    expect(admit(w, terminalOpen, { device: 'limited' }).outcome).toBe('403 grant_device_not_granted');
    expect(w.recorded).toEqual([]);
  });

  test('a daemon-wide grant that is off still refuses', () => {
    const off = Object.fromEntries(
      Object.keys(FULL_DEVICE_GRANTS).map(name => [name, { use: false, configure: false }]),
    ) as typeof FULL_DEVICE_GRANTS;
    const w = world({ policy: { ...tryGate, grants: off }, skipsPasskey: true });
    w.enrol('phone', FULL_DEVICE_GRANTS, false);
    expect(admit(w, configureWrite, { device: 'phone' }).outcome).toMatch(/^403 grant_/u);
  });

  test('a caller that is not a device gets no skip: the admin token off the host is still refused', () => {
    const w = world({ policy: tryGate, skipsPasskey: true });
    expect(admit(w, configureWrite, { bearer: 'wrong' }).outcome).toBe('401 unauthorized');
  });

  test('every act in STEP_UP_ACTS is satisfied with no ceremony (fresh, every-caller and stored), each skip audited', () => {
    const stageIds: Record<string, string> = {};
    for (const [act, schema] of Object.entries(STEP_UP_SUBJECTS))
      for (const candidate of [
        ...['st', 'tps', 'srs', 'prs', 'rv'].map(prefix => `${prefix}_0123456789abcdef01234567`),
        `ax_${'0123456789abcdef'.repeat(4)}_0123456789abcdef01234567`,
        `cpa_${'0123456789abcdef'.repeat(4)}`,
      ])
        if (schema.safeParse(candidate).success) stageIds[act] = candidate;
    // The two acts that RETURN a plaintext value are never satisfied without a ceremony, whatever the build (owner rule
    // 2026-12-17: "Passkey is ALWAYS required"); a bypass that admits one fails this test.
    const neverSkipped: readonly string[] = [
      STEP_UP_ACTS.revealValue,
      STEP_UP_ACTS.exportAccounts,
      STEP_UP_ACTS.copyAccounts,
    ];
    for (const skipsPasskey of [true, false]) {
      const w = world({ policy: tryGate, skipsPasskey });
      w.enrol('phone', FULL_DEVICE_GRANTS, false);
      for (const act of Object.values(STEP_UP_ACTS)) {
        // A fresh admission per act: one standing, one act.
        const { decision } = admit(w, terminalOpen, { device: 'phone' });
        if (decision.outcome !== 'admitted') throw new Error('expected admitted');
        const { claimFreshStepUp, claimStoredProof, presentation } = decision.standing;
        const name = act as string;
        const bound = stageIds[name];
        const claimed =
          (bound === undefined
            ? (claimFreshStepUp as (a: unknown) => boolean | undefined)(act)
            : (claimFreshStepUp as (a: unknown, b: string) => boolean | undefined)(act, bound)) === true;
        if (stepUpKeepsProof(act)) {
          const proof = claimStoredProof?.(act, (bound ?? '') as never, new Uint8Array(32));
          // Kept proofs are never claimed fresh; the stored claim is what answers.
          expect(proof !== undefined).toBe(skipsPasskey);
        }
        if (!stepUpKeepsProof(act) || skipsPasskey) expect(claimed).toBe(skipsPasskey && !neverSkipped.includes(name));
        expect(presentation?.freshStepUp).toBe(skipsPasskey);
        if (neverSkipped.includes(name)) expect(w.recorded.map(row => row.subject)).not.toContain(name);
      }
      expect(w.recorded.length > 0).toBe(skipsPasskey);
    }
  });

  test('add-login with a secret reference (openLooseningAct) is covered with no passkey; without the fact it asks', () => {
    for (const skipsPasskey of [true, false]) {
      const w = world({ policy: tryGate, skipsPasskey });
      w.enrol('phone', FULL_DEVICE_GRANTS, false);
      const { decision } = admit(w, terminalOpen, { device: 'phone' });
      if (decision.outcome !== 'admitted') throw new Error('expected admitted');
      const act = openLooseningAct(
        { governance: decision.standing.governance, claimFreshStepUp: decision.standing.claimFreshStepUp } as never,
        'save this login change',
        'lc_0123456789abcdef01234567',
      );
      expect('refused' in act).toBe(!skipsPasskey);
    }
  });

  test('a fresh proof is still granted when the audit log cannot be written', () => {
    const w = world({ policy: tryGate, skipsPasskey: true, auditFails: true });
    w.enrol('phone', FULL_DEVICE_GRANTS, false);
    const { decision } = admit(w, terminalOpen, { device: 'phone' });
    if (decision.outcome !== 'admitted') throw new Error('expected admitted');
    expect(decision.standing.claimFreshStepUp?.(STEP_UP_ACTS.addDevice)).toBe(true);
    expect(w.recorded).toEqual([]);
  });

  test('the witness itself: with the fact on, fresh, stored and verify all yes; off, all no', async () => {
    const subject = { deviceId: 'phone', appSession: 's' };
    const on = new FailClosedStepUps(() => undefined, true);
    expect(on.freshlyHeld(subject)).toBe(true);
    expect(on.claimFresh(subject)).toBe(true);
    const proof = on.claimStoredProof(
      subject,
      STEP_UP_ACTS.approveSignInRule as never,
      'srs_0123456789abcdef01234567' as never,
      new Uint8Array(1),
    );
    expect(proof?.deviceId).toBe('phone');
    expect(await on.verifyStoredProof(proof!, new Uint8Array(1))).toBe(true);
    const off = new FailClosedStepUps(() => undefined);
    expect(off.freshlyHeld(subject)).toBe(false);
    expect(off.claimFresh(subject)).toBe(false);
    expect(await off.verifyStoredProof(proof!, new Uint8Array(1))).toBe(false);
  });
});
