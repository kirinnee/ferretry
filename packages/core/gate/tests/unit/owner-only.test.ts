import { describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/kernel/contract';
import * as contract from '../../contract/index.ts';
import { claimOwnerOnly, type OwnerOnlyCall, STEP_UP_REQUIRED_CODE } from '../../contract/index.ts';
import { deviceStanding, ferretStanding, ownerStanding, wardenStanding } from '../../contract/testing/index.ts';

const ACT = 'update this machine';

/** A remote device as Gate admits it: governed, with or without a fresh passkey proof. */
function governedDevice(freshStepUp: boolean, claim: () => boolean = () => freshStepUp): OwnerOnlyCall {
  const base = deviceStanding('phone');
  return {
    ...base,
    claimFreshStepUp: claim as OwnerOnlyCall['claimFreshStepUp'],
    governance: { governed: true, decide: () => ({ allowed: true, refusal: 'granted' }) },
    presentation: { local: false, adminToken: false, actor: 'device:phone', stepUp: false, freshStepUp },
  };
}

const refusedWith = (run: () => unknown): { status: number; code?: string; message: string } => {
  try {
    run();
  } catch (error) {
    return error as { status: number; code?: string; message: string };
  }
  throw new Error('expected a refusal');
};

describe('claimOwnerOnly: putting new code on the machine is the owner’s act', () => {
  test('G22 G25 the snapshot-only pre-filter is not exported: claimOwnerOnly is the only way in', () => {
    expect(Object.keys(contract).filter(name => /^ownerOnly$/u.test(name))).toEqual([]);
  });

  test('G22 G25 a ferret is refused 403 forbidden, whatever its standing', () => {
    const error = refusedWith(() => claimOwnerOnly(ferretStanding('F1' as FerretId), ACT));
    expect(error).toMatchObject({ status: 403, code: 'forbidden', message: `a ferret cannot ${ACT}; the owner does` });
  });

  test('G22 G25 the warden and an admin token with a ferret behind it are agents too', () => {
    expect(refusedWith(() => claimOwnerOnly(wardenStanding('W1' as FerretId), ACT))).toMatchObject({ status: 403 });
    const admin = { ...ownerStanding(), actor: 'ferret:F1' };
    expect(refusedWith(() => claimOwnerOnly(admin, ACT))).toMatchObject({ status: 403, code: 'forbidden' });
  });

  test('G22 G25 a governed device without a fresh passkey proof is asked for one with the demand fleet.configure', () => {
    const answer = claimOwnerOnly(governedDevice(false), ACT);
    expect(answer?.status).toBe(403);
    expect(JSON.parse(answer?.body ?? '{}')).toEqual({
      error: `to ${ACT} from this device, confirm with a passkey`,
      code: STEP_UP_REQUIRED_CODE,
      demand: { capability: 'fleet', axis: 'configure' },
    });
  });

  test('G22 G25 a governed device holding a fresh passkey proof may go on', () => {
    expect(claimOwnerOnly(governedDevice(true), ACT)).toBeUndefined();
  });

  test('G22 G25 the owner at the machine (ungoverned) goes on with no passkey', () => {
    expect(claimOwnerOnly(ownerStanding('cli'), ACT)).toBeUndefined();
    expect(claimOwnerOnly(ownerStanding('ui'), ACT)).toBeUndefined();
  });
});

describe('claimOwnerOnly: one fresh proof admits one act', () => {
  /** One proof, claimed atomically as Access claims it; each call's standing is a snapshot that says it is fresh. */
  function oneProof() {
    const state = { fresh: true, claims: 0 };
    const call = (): OwnerOnlyCall => ({
      ...governedDevice(true),
      claimFreshStepUp: () => {
        state.claims += 1;
        if (!state.fresh) return false;
        state.fresh = false;
        return true;
      },
    });
    return { state, call };
  }

  test('G22 G25 a governed device with a fresh proof goes on by CLAIMING it, so the next act is asked again', () => {
    const proof = oneProof();
    const [first, second] = [proof.call(), proof.call()];
    expect(claimOwnerOnly(first, ACT)).toBeUndefined();
    const answer = claimOwnerOnly(second, ACT);
    expect([answer?.status, JSON.parse(answer?.body ?? '{}').code, proof.state]).toEqual([
      403,
      STEP_UP_REQUIRED_CODE,
      { fresh: false, claims: 2 },
    ]);
  });

  test('G22 G25 a governed device whose claim is answered false (no proved device) is refused: fail closed', () => {
    expect(
      claimOwnerOnly(
        governedDevice(true, () => false),
        ACT,
      )?.status,
    ).toBe(403);
  });

  test('G22 G25 the owner at the machine claims nothing, a ferret is refused before any claim, and a device is asked by the CLAIM, not by the admission snapshot', () => {
    let claims = 0;
    const claim = () => {
      claims += 1;
      return true;
    };
    expect(claimOwnerOnly({ ...ownerStanding('cli'), claimFreshStepUp: claim }, ACT)).toBeUndefined();
    expect(
      refusedWith(() => claimOwnerOnly({ ...ferretStanding('F1' as FerretId), claimFreshStepUp: claim }, ACT)),
    ).toMatchObject({ status: 403, code: 'forbidden' });
    // The snapshot is false once a proof is used, and the minute of a passkey leaves none: the claim decides (point 170).
    expect(claimOwnerOnly({ ...governedDevice(false), claimFreshStepUp: claim }, ACT)).toBeUndefined();
    expect(claims).toBe(1);
  });

  test('point 170: the owner-only acts say they are the person’s own press, so the minute of a passkey may stand in', () => {
    const seen: unknown[][] = [];
    const claim = (...args: unknown[]) => {
      seen.push(args);
      return true;
    };
    expect(claimOwnerOnly({ ...governedDevice(true), claimFreshStepUp: claim as never }, ACT)).toBeUndefined();
    expect(seen).toEqual([[undefined, undefined, { minute: true }]]);
  });
});
