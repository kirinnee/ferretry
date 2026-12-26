import { describe, expect, test } from 'bun:test';
import { STEP_UP_ACTS, STEP_UP_REQUIRED_CODE } from '@ferretry/core-gate/contract';
import { jsonResponse } from '@ferretry/kernel/contract';
import { freshPasskeyFirst } from '../../../daemon/routes/onboarding.ts';

/** A call as far as the door reads it: who it is, whether Gate governs it, and the single-use proof the kernel holds for it. */
const callOf = (options: { readonly governed: boolean; readonly proofs: number; readonly ferret?: true }) => {
  let proofs = options.proofs;
  const asked: string[] = [];
  return {
    asked,
    call: {
      credential: options.ferret === true ? { tokenClass: 'ferret', ferret: 'f1' } : { tokenClass: 'device' },
      governance: { governed: options.governed },
      claimFreshStepUp: (act: string) => {
        asked.push(act);
        if (proofs <= 0) return false;
        proofs -= 1;
        return true;
      },
    } as never,
  };
};

const reached: string[] = [];
const handler = freshPasskeyFirst(async () => {
  reached.push('handler');
  return jsonResponse({ ok: true }, 200);
});

describe('the install door: the same as installing from a catalog, first of everything', () => {
  test('a governed device without a fresh passkey is refused with 403 step-up-required, naming fleet configure and the act; nothing starts', async () => {
    reached.length = 0;
    const { call, asked } = callOf({ governed: true, proofs: 0 });
    const answer = await handler(call);
    expect(answer.status).toBe(403);
    const body = JSON.parse(String(answer.body)) as { code: string; demand: { act: string; axis: string } };
    expect(body.code).toBe(STEP_UP_REQUIRED_CODE);
    expect(body.demand).toMatchObject({ axis: 'configure', act: STEP_UP_ACTS.registryInstall });
    expect(asked).toEqual([STEP_UP_ACTS.registryInstall]);
    expect(reached).toEqual([]);
  });

  test('one fresh passkey lets ONE press through; the same proof a second time is refused', async () => {
    reached.length = 0;
    const { call } = callOf({ governed: true, proofs: 1 });
    expect((await handler(call)).status).toBe(200);
    expect((await handler(call)).status).toBe(403);
    expect(reached).toEqual(['handler']);
  });

  test('a ferret is refused before anything, even one the host does not govern', async () => {
    reached.length = 0;
    const { call, asked } = callOf({ governed: false, proofs: 5, ferret: true });
    await expect(handler(call)).rejects.toMatchObject({ status: 403 });
    expect(asked).toEqual([]);
    expect(reached).toEqual([]);
  });

  test('the host’s own admin token (not governed) needs no proof, as with a catalog install', async () => {
    reached.length = 0;
    const { call, asked } = callOf({ governed: false, proofs: 0 });
    expect((await handler(call)).status).toBe(200);
    expect(asked).toEqual([]);
  });
});
