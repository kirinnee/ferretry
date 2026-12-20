import { expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';
import type { SendEntry } from '../../../daemon/lib/attempts/rules.ts';
import { AttemptProjection } from '../../../daemon/lib/attempts/projection.ts';
import { flush } from './support.ts';

const fate = (sendId: string, phase: 'unconfirmed' | 'proven' = 'unconfirmed'): SendEntry => ({
  sendId,
  projectionPending: true,
  order: ['mcp-channel'],
  attempts: [{ n: 1, channel: 'mcp-channel', phase, at: instantFromEpochMs(1800000000000) }],
});

function world() {
  const clock = fixedClock();
  const debt = new Map<string, SendEntry>();
  const applied: SendEntry[] = [];
  const acknowledged: SendEntry[] = [];
  let apply = async (entry: SendEntry) => {
    applied.push(entry);
    return true;
  };
  let ack = async (entry: SendEntry) => {
    acknowledged.push(entry);
    if (debt.get(entry.sendId) !== entry) return false;
    debt.delete(entry.sendId);
    return true;
  };
  let warnings = 0;
  const projection = new AttemptProjection({
    clock,
    warn: () => {
      warnings += 1;
    },
    store: {
      pendingProjections: async () => [...debt.values()],
      acknowledgeProjection: async entry => await ack(entry),
    },
    apply: async entry => await apply(entry),
  });
  return {
    clock,
    debt,
    applied,
    acknowledged,
    projection,
    warnings: () => warnings,
    apply: (fn: typeof apply) => {
      apply = fn;
    },
    ack: (fn: typeof ack) => {
      ack = fn;
    },
  };
}

test('a committed fate is acknowledged only after its public ledger and effects finish', async () => {
  const w = world();
  const entry = fate('invented-one');
  w.debt.set(entry.sendId, entry);
  let finish!: () => void;
  w.apply(async row => {
    w.applied.push(row);
    await new Promise<void>(resolve => {
      finish = resolve;
    });
    return true;
  });
  w.projection.wake();
  await flush();
  expect(w.applied).toEqual([entry]);
  expect(w.acknowledged).toEqual([]);
  expect(w.debt.size).toBe(1);
  finish();
  await flush();
  expect(w.acknowledged).toEqual([entry]);
  expect(w.debt.size).toBe(0);
  w.projection.dispose();
});

test('a failed public write or effect retains durable debt and retries without another send', async () => {
  const w = world();
  const entry = fate('invented-one');
  w.debt.set(entry.sendId, entry);
  let fail = true;
  w.apply(async row => {
    w.applied.push(row);
    if (fail) throw new Error('invented full disk');
    return true;
  });
  w.projection.wake();
  await flush();
  expect(w.acknowledged).toEqual([]);
  expect(w.warnings()).toBe(1);
  await w.clock.advance(1000);
  await flush();
  expect(w.applied).toHaveLength(2);
  fail = false;
  await w.clock.advance(2000);
  await flush();
  expect(w.debt.size).toBe(0);
  expect(w.warnings()).toBe(1);
  w.projection.dispose();
});

test('a failed debt acknowledgement replays idempotent effects before it clears the debt', async () => {
  const w = world();
  const entry = fate('invented-one');
  w.debt.set(entry.sendId, entry);
  let fail = true;
  w.ack(async row => {
    if (fail) throw new Error('invented ack write failure');
    w.debt.delete(row.sendId);
    return true;
  });
  w.projection.wake();
  await flush();
  expect(w.debt.size).toBe(1);
  fail = false;
  await w.clock.advance(1000);
  await flush();
  expect(w.applied).toEqual([entry, entry]);
  expect(w.debt.size).toBe(0);
  w.projection.dispose();
});

test('a newer proof while an old fate is being applied survives the stale acknowledgement', async () => {
  const w = world();
  const old = fate('invented-one');
  const proven = fate(old.sendId, 'proven');
  w.debt.set(old.sendId, old);
  w.apply(async entry => {
    w.applied.push(entry);
    if (entry === old) {
      w.debt.set(proven.sendId, proven);
      w.projection.wake();
    }
    return true;
  });
  w.projection.wake();
  await flush();
  expect(w.applied).toEqual([old, proven]);
  expect(w.acknowledged).toEqual([old, proven]);
  expect(w.debt.size).toBe(0);
  w.projection.dispose();
});

test('a blocked ownership return leaves its debt without spinning, and a later wake retries it', async () => {
  const w = world();
  const entry = fate('invented-one');
  w.debt.set(entry.sendId, entry);
  w.apply(async row => {
    w.applied.push(row);
    return false;
  });
  for (let n = 0; n < 1000; n += 1) w.projection.wake();
  await flush();
  expect(w.applied).toHaveLength(2);
  expect(w.acknowledged).toEqual([]);
  w.apply(async row => {
    w.applied.push(row);
    return true;
  });
  w.projection.wake();
  await flush();
  expect(w.debt.size).toBe(0);
  w.projection.dispose();
});

test('stopping during an effect retains debt, cancels retry, and ignores future wakes', async () => {
  const w = world();
  const entry = fate('invented-one');
  w.debt.set(entry.sendId, entry);
  let finish!: () => void;
  w.apply(async row => {
    w.applied.push(row);
    await new Promise<void>(resolve => {
      finish = resolve;
    });
    return true;
  });
  w.projection.wake();
  await flush();
  w.projection.dispose();
  finish();
  await flush();
  w.projection.wake();
  await w.clock.advance(60000);
  await flush();
  expect(w.acknowledged).toEqual([]);
  expect(w.applied).toEqual([entry]);
  expect(w.debt.size).toBe(1);
});

test('a fresh worker replays debt without relying on the previous process wakeup', async () => {
  const w = world();
  const entry = fate('invented-one');
  w.debt.set(entry.sendId, entry);
  w.projection.dispose();
  const restarted = new AttemptProjection({
    clock: w.clock,
    warn: () => {},
    store: {
      pendingProjections: async () => [...w.debt.values()],
      acknowledgeProjection: async row => {
        w.debt.delete(row.sendId);
        return true;
      },
    },
    apply: async row => {
      w.applied.push(row);
      return true;
    },
  });
  restarted.wake();
  await flush();
  expect(w.applied).toEqual([entry]);
  expect(w.debt.size).toBe(0);
  restarted.dispose();
});
