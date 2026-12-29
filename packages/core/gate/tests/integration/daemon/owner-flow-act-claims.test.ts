/**
 * THE OWNER'S FLOWS CLAIM THE ACT THEIR PROOF IS STAMPED WITH, over Access's REAL step-up service, registry and WebAuthn
 * verifier (no fake claim stands in for the registry).
 *
 * The app proves whatever act a refusal names (`step-up-gate.ts#soleProof`), and Access takes a stamped proof only for the
 * act that is named (an act-less claim takes only an unstamped one). So a route whose refusal NAMES an act but whose
 * claim names none locks the owner out: they prove it, retry, and are refused again. Each flow below proves its own act
 * and is accepted once, and a proof for a different act (or the worker's) is refused and left where it is.
 */
import { describe, expect, test } from 'bun:test';
import type { ConfigAccessJudgement, CallStanding } from '@ferretry/kernel/contract';
import { fixture, passkeyStepUp, phone } from '../../../../../plugins/access/tests/support/daemon/step-up-fixture.ts';
import {
  claimEveryCallerProof,
  claimOwnerOnly,
  type ClaimFreshStepUp,
  type MachineSkippableStepUpAct,
  type OwnerOnlyCall,
  STEP_UP_ACTS,
} from '../../../contract/index.ts';
import { judgeConfigAccess } from '../../../daemon/lib/policy/config-access.ts';
import { judgeLooseningWrite } from '../../../daemon/lib/policy/config-judge.ts';

/** A phone with a registered passkey and no step-up held, and a function that proves the passkey for one act. */
async function enrolled() {
  const access = fixture({ window: { minutes: 0 } });
  const prove = await passkeyStepUp(access);
  access.registry.forgetDevice(phone.deviceId);
  // Exactly what admission hands a route for a machine-skippable act: the registry's claim on this device's one proof.
  const claimFreshStepUp = ((act?: MachineSkippableStepUpAct, subject?: string) =>
    subject === undefined
      ? access.service.claimFresh(phone, act)
      : (access.service.claimFresh as (s: unknown, a: unknown, b: string) => boolean)(
          phone,
          act,
          subject,
        )) as ClaimFreshStepUp;
  const governance = { governed: true, watch: () => undefined, decide: () => ({ allowed: true, refusal: 'granted' }) };
  const standing = { claimFreshStepUp, governance } as unknown as CallStanding;
  const ownerCall: OwnerOnlyCall = {
    claimFreshStepUp,
    governance: { governed: true, decide: () => ({ allowed: true, refusal: 'granted' }) } as never,
    presentation: { local: false, adminToken: false, actor: 'device:phone', stepUp: false, freshStepUp: true },
  };
  return { prove, standing, ownerCall, claimFreshStepUp };
}

const confirm = (standing: CallStanding): ConfigAccessJudgement => ({
  plugin: 'runtimes',
  path: 'machine.yaml',
  act: 'confirm',
  actor: 'owner-viewer',
  standing,
});

const allowed = (verdict: ReturnType<typeof judgeConfigAccess>) => verdict.allowed;

describe('config confirm (POST /v1/config/confirm) claims loosen-config', () => {
  test('should accept the owner’s loosen-config proof, once', async () => {
    const { prove, standing } = await enrolled();
    await prove(STEP_UP_ACTS.loosenConfig);

    expect(allowed(judgeConfigAccess(confirm(standing)))).toBe(true);
    // the proof is spent: the same standing cannot confirm again
    expect(allowed(judgeConfigAccess(confirm(standing)))).toBe(false);
  });

  test('should refuse a proof for another act, and leave it for its own act', async () => {
    const { prove, standing, claimFreshStepUp } = await enrolled();
    await prove(STEP_UP_ACTS.registerWorker);

    expect(allowed(judgeConfigAccess(confirm(standing)))).toBe(false);
    expect(claimFreshStepUp(STEP_UP_ACTS.registerWorker)).toBe(true);
  });

  test('should still let an unlock’s unstamped proof loosen a write, and refuse a worker proof', async () => {
    const unstamped = await enrolled();
    await unstamped.prove(undefined as never);
    expect(
      judgeLooseningWrite({ ...confirm(unstamped.standing), path: 'machine.yaml', secretAdd: false } as never),
    ).toBe('apply');

    const worker = await enrolled();
    await worker.prove(STEP_UP_ACTS.registerWorker);
    expect(judgeLooseningWrite({ ...confirm(worker.standing), path: 'machine.yaml', secretAdd: false } as never)).toBe(
      'hold',
    );
  });
});

describe('claimOwnerOnly with the act its refusal names', () => {
  test.each([
    ['the browser proxy test (test-browser-proxy)', STEP_UP_ACTS.testBrowserProxy, STEP_UP_ACTS.loosenConfig],
    ['deleting older copies (delete-older-copies)', STEP_UP_ACTS.deleteOlderCopies, STEP_UP_ACTS.loosenConfig],
  ] as const)('should accept %s’s own proof once and refuse another act’s', async (_name, own, other) => {
    const accepted = await enrolled();
    await accepted.prove(own);
    expect(claimOwnerOnly(accepted.ownerCall, 'do it', own)).toBeUndefined();
    const again = claimOwnerOnly(accepted.ownerCall, 'do it', own);
    expect(again?.status).toBe(403);
    expect(JSON.parse(again?.body ?? '{}').demand).toEqual({ capability: 'fleet', axis: 'configure', act: own });

    const refused = await enrolled();
    await refused.prove(other);
    expect(claimOwnerOnly(refused.ownerCall, 'do it', own)?.status).toBe(403);
    // the other act's proof was not spent by the refused claim
    expect(refused.claimFreshStepUp(other)).toBe(true);
  });

  test('should accept the default account’s own approve-account-default proof for its one default, once, and refuse another act’s', async () => {
    const subject = `ad_${'0123456789abcdef01234567'}` as const;
    const accepted = await enrolled();
    await accepted.prove(STEP_UP_ACTS.approveAccountDefault as never, subject);
    expect(claimEveryCallerProof(accepted.ownerCall, STEP_UP_ACTS.approveAccountDefault, subject)).toBe(true);
    expect(claimEveryCallerProof(accepted.ownerCall, STEP_UP_ACTS.approveAccountDefault, subject)).toBe(false);

    const otherAct = await enrolled();
    await otherAct.prove(STEP_UP_ACTS.loosenConfig);
    expect(claimEveryCallerProof(otherAct.ownerCall, STEP_UP_ACTS.approveAccountDefault, subject)).toBe(false);
    // the other act's proof was not spent by the refused claim
    expect(otherAct.claimFreshStepUp(STEP_UP_ACTS.loosenConfig)).toBe(true);

    const otherDefault = await enrolled();
    await otherDefault.prove(STEP_UP_ACTS.approveAccountDefault as never, subject);
    expect(
      claimEveryCallerProof(otherDefault.ownerCall, STEP_UP_ACTS.approveAccountDefault, `ad_${'f'.repeat(24)}`),
    ).toBe(false);
  });

  test('should keep an act-less owner-only act on an unstamped proof, and name no act', async () => {
    const stamped = await enrolled();
    await stamped.prove(STEP_UP_ACTS.loosenConfig);
    const refused = claimOwnerOnly(stamped.ownerCall, 'update this machine');
    expect(refused?.status).toBe(403);
    expect(JSON.parse(refused?.body ?? '{}').demand).toEqual({ capability: 'fleet', axis: 'configure' });

    const unstamped = await enrolled();
    await unstamped.prove(undefined as never);
    expect(claimOwnerOnly(unstamped.ownerCall, 'update this machine')).toBeUndefined();
  });
});
