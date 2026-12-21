import { testArrival, device as testDevice, owner as testOwner } from '@ferretry/kernel/testing';
import { describe, expect, test } from 'bun:test';
import type { CallContext, FerretId } from '@ferretry/kernel/contract';
import {
  claimOwnerValue,
  FULL_DEVICE_GRANTS,
  ownerValueDevice,
  STEP_UP_ACTS,
  stepUpSkippableAtMachine,
  type OwnerValueSubject,
  type OwnerValueTarget,
} from '../../contract/index.ts';
import { deviceStanding, ferretStanding, ownerStanding } from '../../contract/testing/index.ts';
import { reserveReveal, OwnerValueStages } from '../../daemon/lib/owner-values.ts';

const target: OwnerValueTarget = { kind: 'account', account: 'WORK', field: 'password' };
function world() {
  let now = 0,
    sequence = 0;
  const records: unknown[] = [];
  const budget: { device: string; at: number }[] = [];
  const stages = new OwnerValueStages({
    now: () => now,
    newSubject: () => `rv_${(++sequence).toString(16).padStart(24, '0')}` as OwnerValueSubject,
    record: async (...args) => {
      records.push(args);
    },
    takeReveal: async (device, at) => {
      const live = budget.filter(each => each.at > at - 3_600_000);
      if (live.length >= 10 || live.filter(each => each.device === device).length >= 10) return false;
      budget.push({ device, at });
      return true;
    },
  });
  const base = deviceStanding('phone');
  const principal = base.credential?.tokenClass === 'device' ? base.credential.principal : undefined;
  const call: CallContext = {
    ...base,
    params: new Map(),
    request: {
      method: 'POST',
      path: '/v1/accounts/WORK/reveal',
      query: new Map(),
      headers: new Map(),
      arrival: testArrival(testDevice('phone')),
      principal,
      text: async () => '{"field":"password"}',
    },
    governance: { governed: true, decide: () => ({ allowed: true, refusal: 'granted' }) },
  };
  return {
    stages,
    records,
    call,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('the owner value authority', () => {
  test('the host admin and arrivedOnHost never qualify', () => {
    const { call } = world();
    expect(() => ownerValueDevice({ ...call, ...ownerStanding() }, 'fleet')).toThrow('governed paired device');
    expect(() =>
      ownerValueDevice(
        {
          ...call,
          request: { ...call.request, arrival: testArrival(testOwner()) },
          presentation: { ...call.presentation!, adminToken: true },
        },
        'fleet',
      ),
    ).toThrow('governed paired device');
  });
  test('ferret/session credentials are refused before a body read', () => {
    const { call } = world();
    let reads = 0;
    const request = {
      ...call.request,
      text: async () => {
        reads++;
        throw new Error('must not read');
      },
    };
    expect(() => ownerValueDevice({ ...call, ...ferretStanding('F1' as FerretId), request }, 'fleet')).toThrow();
    expect(reads).toBe(0);
  });
  test('a device must hold configure in its own grants and the effective decision', () => {
    const { call } = world();
    expect(ownerValueDevice(call, 'fleet')).toBe('phone');
    expect(() =>
      ownerValueDevice(
        {
          ...call,
          presentation: {
            ...call.presentation!,
            deviceGrants: {
              ...FULL_DEVICE_GRANTS,
              fleet: { use: true, configure: false },
            },
          },
        },
        'fleet',
      ),
    ).toThrow('fleet.configure');
    expect(() =>
      ownerValueDevice(
        { ...call, governance: { governed: true, decide: () => ({ allowed: false, refusal: 'not-granted' }) } },
        'fleet',
      ),
    ).toThrow('fleet.configure');
    expect(() => ownerValueDevice({ ...call, request: { ...call.request, principal: undefined } }, 'fleet')).toThrow();
    expect(() => ownerValueDevice({ ...call, governance: undefined }, 'fleet')).toThrow();
  });
  test('no proof and a proof for another subject are refused even on an unlocked device; a proof is single-use', async () => {
    const { stages, call } = world();
    expect(stepUpSkippableAtMachine(STEP_UP_ACTS.revealValue)).toBe(false);
    expect(stepUpSkippableAtMachine(STEP_UP_ACTS.exportAccounts)).toBe(false);
    const refused = await claimOwnerValue(call, stages, 'phone', target, 'fleet');
    expect(refused?.status).toBe(403);
    const subject = JSON.parse(refused?.body ?? '{}').demand.subject;
    let proof = subject;
    const proved = {
      ...call,
      presentation: { ...call.presentation!, stepUp: true, freshStepUp: true },
      claimFreshStepUp: ((act: unknown, bound: unknown) => {
        if (act !== STEP_UP_ACTS.revealValue || bound !== proof) return false;
        proof = '';
        return true;
      }) as CallContext['claimFreshStepUp'],
    };
    expect((await claimOwnerValue(proved, stages, 'phone', { ...target, field: 'note' }, 'fleet'))?.status).toBe(403);
    expect(await claimOwnerValue(proved, stages, 'phone', target, 'fleet')).toBeUndefined();
    expect((await claimOwnerValue(proved, stages, 'phone', target, 'fleet'))?.status).toBe(403);
    expect(stages.subjectOf(subject, 'phone')).toBeUndefined();
  });
  test('the eleventh reveal across devices is refused in words and the hourly window expires', async () => {
    const { stages, advance } = world();
    for (let i = 0; i < 10; i++) {
      const device = `phone-${i}`;
      await stages.consume(stages.stage(device, target), device);
    }
    await expect(stages.consume(stages.stage('tablet', target), 'tablet')).rejects.toThrow('Ten reveal attempts');
    advance(3_600_000);
    await stages.consume(stages.stage('tablet', target), 'tablet');
  });
  test('a subject is per-device, bounded in time and revoked with its device', async () => {
    const { stages, advance } = world();
    const id = stages.stage('phone', target);
    expect(stages.stage('phone', target)).toBe(id);
    expect(stages.subjectOf(id, 'other')).toBeUndefined();
    await expect(stages.consume(id, 'other')).rejects.toThrow('expired');
    advance(300_000);
    expect(stages.subjectOf(id, 'phone')).toBeUndefined();
    const fresh = stages.stage('phone', target);
    expect(stages.live('phone')).toBe(true);
    stages.revoke('phone');
    expect(stages.live('phone')).toBe(false);
    expect(stages.subjectOf(fresh, 'phone')).toBeUndefined();
    expect(() => stages.stage('phone', target)).toThrow('revoked');
    await expect(stages.record('phone', target, 'succeeded')).rejects.toThrow('revoked');
  });
  test('stages are bounded; expired entries free space; audit takes names and outcome only', async () => {
    const { stages, advance, records } = world();
    for (let i = 0; i < 256; i++) stages.stage(`phone-${i}`, target);
    expect(() => stages.stage('overflow', target)).toThrow('Too many');
    advance(300_000);
    stages.stage('phone', target);
    await stages.record('phone', target, 'succeeded');
    await stages.record('phone', target, 'refused');
    expect(records).toEqual([
      ['phone', target, 'succeeded'],
      ['phone', target, 'refused'],
    ]);
    expect(JSON.stringify(records)).not.toMatch(/value|prefix|length|hash/u);
  });
});

test('the pure reveal budget drops expired slots and adds none when full', () => {
  let entries: { device: string; at: number }[] = [];
  for (let i = 0; i < 10; i++) entries = reserveReveal(entries, 'phone', 0).reveals;
  expect(reserveReveal(entries, 'phone', 0)).toEqual({ allowed: false, reveals: entries });
  expect(reserveReveal(entries, 'tablet', 0).allowed).toBe(false);
  expect(reserveReveal(entries, 'phone', 3_600_000)).toEqual({
    allowed: true,
    reveals: [{ device: 'phone', at: 3_600_000 }],
  });
});
