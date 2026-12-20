import { expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { ok } from '@ferretry/std';
import { CONTEXT_FOLD_STATE, CONTEXT_FOLD_VERSION, UsagePort } from '../../contract/index.ts';
import usage from '../../daemon/index.ts';
import { emptyFold } from '../../daemon/lib/context/fold-state.ts';
import type { RetentionStanding } from '../../daemon/lib/context/retention.ts';
import { usage as usageEvent } from '../support/context-fixtures.ts';

async function boot() {
  const id = ferretId('retention-fixture');
  const ferrets = new FakeFerrets();
  ferrets.add({ id, state: 'stopped', login: 'work' });
  let standing: RetentionStanding = 'present';
  let broken = false;
  let asked = 0;
  ferrets.retentionStanding = async () => {
    if (broken) throw new Error('lineage unavailable');
    return standing;
  };
  const h = await testHost({
    plugins: [usage],
    clock: fixedClock('2026-12-20T09:30:00.000Z'),
    fakes: {
      ferrets,
      logins: fakeLogins([sampleLogin('work')]),
      vault: new FakeVault(),
      conversation: {
        ...fakeConversation(),
        events: async (_id: string, options: { from?: number }) => {
          asked += 1;
          return ok({
            v: 1,
            file: 'fixture',
            checkpoint: 'fixture-prefix',
            spendFromOffset: 0,
            from: options.from ?? 0,
            end: 100,
            size: 100,
            events: options.from === 0 ? [usageEvent(1)] : [],
          });
        },
      },
    },
  });
  return {
    h,
    id,
    standing: (next: RetentionStanding) => {
      standing = next;
    },
    broken: () => {
      broken = true;
    },
    asked: () => asked,
  };
}

test('a committed purge refuses cached Context and sessionSpend and removes its fold', async () => {
  const w = await boot();
  try {
    expect((await w.h.request('GET', `/v1/ferrets/${w.id}/context`)).status).toBe(200);
    expect(w.h.state('usage').raw(CONTEXT_FOLD_STATE, w.id)).toBeDefined();
    w.standing('gone');
    const result = await w.h.provided(UsagePort).sessionSpend([w.id]);
    expect(result.get(w.id)).toMatchObject({ status: 'unreadable', note: expect.stringContaining('deleted') });
    expect(result.get(w.id)).not.toHaveProperty('cost');
    expect(w.h.state('usage').raw(CONTEXT_FOLD_STATE, w.id)).toBeUndefined();
    expect((await w.h.request('GET', `/v1/ferrets/${w.id}/context`)).status).toBe(503);
    expect(w.asked()).toBe(1);
  } finally {
    await w.h.stop();
  }
});

test('the boot and periodic sweep remove crash-orphans but keep archived and unavailable standing', async () => {
  const w = await boot();
  try {
    // An orphan is exactly what a crash between a landed write and its guard can leave.
    const plant = () =>
      w.h
        .state('usage')
        .plant(CONTEXT_FOLD_STATE, JSON.stringify({ format: 1, v: CONTEXT_FOLD_VERSION, fold: emptyFold() }), w.id);
    plant();
    w.standing('unavailable');
    await w.h.runJob('usage-context-sweep-boot');
    expect(w.h.state('usage').raw(CONTEXT_FOLD_STATE, w.id)).toBeDefined();
    w.standing('present'); // Includes archived identities; no live-list membership is consulted.
    await w.h.runJob('usage-context-sweep');
    expect(w.h.state('usage').raw(CONTEXT_FOLD_STATE, w.id)).toBeDefined();
    w.standing('gone');
    await w.h.runJob('usage-context-sweep');
    expect(w.h.state('usage').raw(CONTEXT_FOLD_STATE, w.id)).toBeUndefined();
    plant();
    w.broken();
    await w.h.runJob('usage-context-sweep-boot');
    expect(w.h.state('usage').raw(CONTEXT_FOLD_STATE, w.id)).toBeDefined();
    const result = await w.h.provided(UsagePort).sessionSpend([w.id]);
    expect(result.get(w.id)).toMatchObject({ status: 'unreadable' });
    expect(w.asked()).toBe(0);
  } finally {
    await w.h.stop();
  }
});
