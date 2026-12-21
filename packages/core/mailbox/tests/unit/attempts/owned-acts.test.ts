import { expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import {
  KeyedSerialExecutor,
  parseSessionId,
  type LedgerRecord,
  type SendLedger,
  type SendSettlement,
} from '../../../contract/index.ts';
import { OwnedSendActs, type InspectOwned } from '../../../daemon/lib/attempts/owned-acts.ts';
import { guardedSendActs } from '../../../daemon/lib/attempts/guarded-acts.ts';
import type { SessionSendService } from '../../../daemon/lib/delivery/service.ts';
import type { SendEntry } from '../../../daemon/lib/attempts/rules.ts';

function world(phase: 'prepared' | 'unconfirmed' | 'proven' = 'unconfirmed') {
  const id = parseSessionId('invented-ferret');
  const clock = fixedClock();
  let row: LedgerRecord = {
    sendId: 'invented-send',
    owner: 'tail',
    acceptedAt: clock.now(),
    acceptedTurn: 0,
    path: 'native-inline',
    message: 'Invented words.',
    fate: 'accepted',
  };
  let entry: SendEntry | undefined = {
    sendId: row.sendId,
    order: ['app-server'],
    attempts: [
      {
        n: 1,
        channel: 'app-server',
        phase,
        at: clock.now(),
        ...(phase === 'unconfirmed' ? { execution: { started: true } } : {}),
      },
    ],
  };
  let checked = true;
  let writes = 0;
  let reads = 0;
  let failed = false;
  const metadata = new KeyedSerialExecutor();
  const lane = new KeyedSerialExecutor();
  const ledger = {
    list: async () => [row],
    settle: async (_id: string, _send: string, patch: SendSettlement) => {
      if (failed) throw new Error('invented disk failure');
      writes += 1;
      row = { ...row, ...patch };
      return row;
    },
  } as unknown as SendLedger;
  const inspect: InspectOwned = async (_id, _send, work) =>
    await metadata.runExclusive(async () => {
      reads += 1;
      return await work({ row, entry, checked });
    });
  const gate = new OwnedSendActs({ ledger, inspect, clock, changed: () => {} }).gate;
  return {
    id,
    gate,
    lane,
    ledger,
    row: () => row,
    writes: () => writes,
    reads: () => reads,
    change: (patch: Partial<LedgerRecord>) => {
      row = { ...row, ...patch };
    },
    missing: (healthy: boolean) => {
      entry = undefined;
      checked = healthy;
    },
    fail: () => {
      failed = true;
    },
  };
}

test('uncertain take-back commits its fate once and never reads, clears or presses the ordinary pane', async () => {
  const w = world();
  let ordinary = 0;
  const old = async () => {
    ordinary += 1;
    return w.row();
  };
  const result = await w.gate.cancel(w.id, 'invented-send', old, w.lane);
  expect(result.fate).toBe('cancelled');
  expect(result.cancelEffect).toBeUndefined();
  await w.gate.cancel(w.id, 'invented-send', old, w.lane);
  expect(w.writes()).toBe(1);
  expect(ordinary).toBe(0);
});

test('prepared or checked missing work has a truthful never-in-pane take-back; an unchecked missing entry does not', async () => {
  const prepared = world('prepared');
  expect(
    (
      await prepared.gate.cancel(
        prepared.id,
        'invented-send',
        async () => {
          throw new Error('pane');
        },
        prepared.lane,
      )
    ).cancelEffect,
  ).toBe('not_in_pane');
  for (const healthy of [true, false]) {
    const w = world();
    w.missing(healthy);
    const row = await w.gate.cancel(
      w.id,
      'invented-send',
      async () => {
        throw new Error('pane');
      },
      w.lane,
    );
    expect(row.cancelEffect).toBe(healthy ? 'not_in_pane' : undefined);
  }
});

test('a committed proof forbids take-back even while its public delivered verdict is still owed', async () => {
  const w = world('proven');
  await expect(
    w.gate.cancel(
      w.id,
      'invented-send',
      async () => {
        throw new Error('pane');
      },
      w.lane,
    ),
  ).rejects.toThrow('already been received');
  expect(w.writes()).toBe(0);
});

test('automatic and direct service retries, Enter and stuck-submit never reach the pane for an owned send', async () => {
  const w = world();
  let physical = 0;
  const old = async () => {
    physical += 1;
    return w.row();
  };
  for (const by of ['daemon', 'person'] as const)
    await expect(w.gate.reattempt(w.id, 'invented-send', { by, force: true }, old, w.lane)).rejects.toThrow(
      'new-id Retry',
    );
  await expect(w.gate.submit(w.id, 'invented-send', old, w.lane)).rejects.toThrow('cannot be pressed');
  expect(await w.gate.resubmit(w.id, 'invented-send', old, w.lane)).toBeUndefined();
  expect(
    await w.gate.resubmitStuck(
      w.id,
      'invented-send',
      async () => {
        physical += 1;
        return 'refused';
      },
      w.lane,
    ),
  ).toBe('refused');
  expect(physical).toBe(0);
  expect(w.writes()).toBe(0);
});

test('ordinary rows take their original act without opening the native store or changing the service object', async () => {
  const w = world();
  w.change({ owner: undefined });
  let called = 0;
  expect(
    await w.gate.cancel(
      w.id,
      'invented-send',
      async () => {
        called += 1;
        return w.row();
      },
      w.lane,
    ),
  ).toBe(w.row());
  expect(called).toBe(1);
  expect(w.reads()).toBe(0);
  const base = {} as SessionSendService;
  expect(guardedSendActs(base, undefined, w.lane)).toBe(base);
});

test('ownership that changes while waiting escapes the lane before the ordinary service takes that same lane', async () => {
  const w = world();
  let release!: () => void;
  let entered!: () => void;
  const inside = new Promise<void>(resolve => {
    entered = resolve;
  });
  const held = w.lane.run(w.id, async () => {
    entered();
    await new Promise<void>(resolve => {
      release = resolve;
    });
    w.change({ owner: 'mailbox', untyped: undefined });
  });
  await inside;
  const cancel = w.gate.cancel(w.id, 'invented-send', async () => await w.lane.run(w.id, async () => w.row()), w.lane);
  await Promise.resolve();
  release();
  await held;
  expect((await cancel).owner).toBe('mailbox');
  expect(w.writes()).toBe(0);
});

test('a failed take-back write grants no success and never falls through to an ordinary clear', async () => {
  const w = world('prepared');
  w.fail();
  let clears = 0;
  await expect(
    w.gate.cancel(
      w.id,
      'invented-send',
      async () => {
        clears += 1;
        return w.row();
      },
      w.lane,
    ),
  ).rejects.toThrow('disk failure');
  expect(clears).toBe(0);
  expect(w.row().fate).toBe('accepted');
});
