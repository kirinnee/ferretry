/**
 * THE OWNER REVEAL'S PASSKEY, ON THE REAL PATH (owner rule 2026-12-17: "Passkey is ALWAYS required"):
 *  1. a test/preview build (`skipsPasskey`) never admits `reveal-value` or `export-accounts` on a claim, bypass or not;
 *  2. the shipped reveal routes reach their handler with NO generic step-up asked or spent (per-action confirmation on or
 *     off, a step-up current or absent, a zero-minute window), so the handler stages the reveal and the browser is asked
 *     EXACTLY ONE passkey: the subject-bound one.
 * Real Gate admission over the support world, the shipped route descriptors, and the real `claimOwnerValue` helper.
 */
import { describe, expect, test } from 'bun:test';
import {
  claimOwnerValue,
  DEFAULT_GATE_CONFIG,
  DEFAULT_GATE_SECURITY,
  FULL_DEVICE_GRANTS,
  type OwnerValueSubject,
  STEP_UP_ACTS,
} from '../../../../contract/index.ts';
import type { CallContext } from '@ferretry/kernel/contract';
import { OwnerValueStages } from '../../../../daemon/lib/owner-values.ts';
import { holder } from '../../../../contract/testing/index.ts';
import { admit, declaredRoute, type World, world } from '../support.ts';

const REVEAL_ROUTES = ['POST /v1/secrets/reveal', 'POST /v1/accounts/:id/reveal', 'POST /v1/accounts/export'] as const;
const subjectOf = (id: string) => ({ deviceId: id, appSession: `s-${id}` });
const target = { kind: 'secret' as const, name: 'TOKEN', scope: 'machine' as const };
const exportTarget = { kind: 'export' as const, accounts: ['WORK'], seeds: false, recoveryCodes: false };
const VALUE_ACTS = [STEP_UP_ACTS.revealValue, STEP_UP_ACTS.exportAccounts] as const;
const EXPORT_SUBJECT = `ax_${'a'.repeat(64)}_${'b'.repeat(24)}`;
const REVEAL_SUBJECT = `rv_${'c'.repeat(24)}`;

function stagesOf(): OwnerValueStages {
  let n = 0;
  return new OwnerValueStages({
    now: () => 0,
    newSubject: t =>
      (t.kind === 'export'
        ? `ax_${'a'.repeat(64)}_${(++n).toString(16).padStart(24, '0')}`
        : `rv_${(++n).toString(16).padStart(24, '0')}`) as OwnerValueSubject,
    record: async () => undefined,
    takeReveal: async () => true,
  });
}

function admitted(w: World, route: Awaited<ReturnType<typeof declaredRoute>>) {
  const { decision, outcome } = admit(w, route, { device: 'phone', method: 'POST', path: route.path });
  if (decision.outcome !== 'admitted') throw new Error(`expected admitted, got ${outcome}`);
  return decision.standing;
}

describe('a passkey-skipping build never admits a value-returning act on a claim', () => {
  test('reveal-value and export-accounts are refused on every claim shape, and nothing is named skipped', () => {
    const w = world({ skipsPasskey: true });
    w.enrol('phone', FULL_DEVICE_GRANTS, false);
    const { decision } = admit(w, REVEAL_ROUTE_STUB, { device: 'phone' });
    if (decision.outcome !== 'admitted') throw new Error('expected admitted');
    const claim = decision.standing.claimFreshStepUp as (a: unknown, b?: string) => boolean | undefined;
    for (const act of VALUE_ACTS) {
      expect(claim(act)).toBe(false);
      expect(claim(act, '')).toBe(false);
      expect(claim(act, act === STEP_UP_ACTS.exportAccounts ? EXPORT_SUBJECT : REVEAL_SUBJECT)).toBe(false);
    }
    expect(w.recorded).toEqual([]);
  });

  test('a proof bound to the exact act and subject is still taken once in that build', () => {
    const w = world({ skipsPasskey: true });
    w.enrol('phone', FULL_DEVICE_GRANTS, false);
    const { decision } = admit(w, REVEAL_ROUTE_STUB, { device: 'phone' });
    if (decision.outcome !== 'admitted') throw new Error('expected admitted');
    const claim = decision.standing.claimFreshStepUp as (a: unknown, b?: string) => boolean | undefined;
    w.stepUps.grantBound(subjectOf('phone'), STEP_UP_ACTS.revealValue, REVEAL_SUBJECT);
    expect(claim(STEP_UP_ACTS.revealValue, `rv_${'d'.repeat(24)}`)).toBe(false);
    expect(claim(STEP_UP_ACTS.exportAccounts, REVEAL_SUBJECT)).toBe(false);
    expect(claim(STEP_UP_ACTS.revealValue, REVEAL_SUBJECT)).toBe(true);
    expect(claim(STEP_UP_ACTS.revealValue, REVEAL_SUBJECT)).toBe(false);
  });
});

const REVEAL_ROUTE_STUB = {
  method: 'POST',
  path: '/v1/test',
  minimum: 'operator',
  caller: 'any',
  audit: { skip: 'test' },
  guard: { none: 'test' },
} as never;

describe('the shipped reveal routes ask exactly one passkey: the subject-bound one', () => {
  const cases: {
    readonly name: string;
    readonly stepUpOnActions: boolean;
    readonly window: number;
    readonly generic: boolean;
  }[] = [];
  for (const stepUpOnActions of [true, false])
    for (const window of [DEFAULT_GATE_SECURITY.stepUpWindowMinutes, 0])
      for (const generic of [true, false])
        cases.push({
          name: `per-action ${stepUpOnActions ? 'on' : 'off'}, window ${window} min, generic step-up ${generic ? 'current' : 'absent'}`,
          stepUpOnActions,
          window,
          generic,
        });

  for (const key of REVEAL_ROUTES)
    for (const c of cases)
      test(`${key}: ${c.name}`, async () => {
        const route = await declaredRoute(key);
        const w = world({
          policy: {
            ...DEFAULT_GATE_CONFIG,
            security: {
              ...DEFAULT_GATE_SECURITY,
              stepUpOnActions: c.stepUpOnActions,
              stepUpWindowMinutes: c.window,
            },
          },
        });
        w.enrol('phone', FULL_DEVICE_GRANTS, true);
        if (c.generic) w.stepUps.grant(subjectOf('phone'), false);
        // 1. Admission reaches the handler: no unnamed generic step-up is asked before the reveal is staged.
        const standing = admitted(w, route);
        // 2. The handler stages the reveal and names the bound demand: the ONE ask the browser answers.
        const stages = stagesOf();
        const call = { claimFreshStepUp: standing.claimFreshStepUp } as unknown as CallContext;
        const capability = key.includes('/accounts/') ? 'fleet' : 'secrets';
        const isExport = key === 'POST /v1/accounts/export';
        const act = isExport ? STEP_UP_ACTS.exportAccounts : STEP_UP_ACTS.revealValue;
        const asked = isExport ? exportTarget : target;
        const refused = await claimOwnerValue(call, stages, holder('phone'), asked, capability);
        expect(refused?.status).toBe(403);
        const demand = JSON.parse(refused?.body ?? '{}').demand;
        expect(demand).toMatchObject({ capability, axis: 'configure', act });
        expect(String(demand.subject)).toMatch(isExport ? /^ax_/u : /^rv_/u);
        // 3. The browser proves that subject's passkey once and retries: the SAME route admits, the claim takes it.
        w.stepUps.grantBound(subjectOf('phone'), act, demand.subject);
        const retried = admitted(w, route);
        const retryCall = { claimFreshStepUp: retried.claimFreshStepUp } as unknown as CallContext;
        expect(await claimOwnerValue(retryCall, stages, holder('phone'), asked, capability)).toBeUndefined();
        // 4. One proof, one reveal.
        expect((await claimOwnerValue(retryCall, stages, holder('phone'), asked, capability))?.status).toBe(403);
      });

  test('the unlock and both configure grants are still asked before the handler', async () => {
    const route = await declaredRoute('POST /v1/secrets/reveal');
    const w = world();
    w.enrol('phone', FULL_DEVICE_GRANTS, false);
    expect(admit(w, route, { device: 'phone', method: 'POST', path: route.path }).outcome).toBe('401 unlock_required');
    w.enrol('narrow', { ...FULL_DEVICE_GRANTS, secrets: { use: true, configure: false } }, true);
    expect(admit(w, route, { device: 'narrow', method: 'POST', path: route.path }).outcome).toMatch(/^403 grant_/u);
  });
});
