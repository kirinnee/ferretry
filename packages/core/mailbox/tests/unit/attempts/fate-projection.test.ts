import { expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import type { LedgerRecord, SendSettlement } from '../../../contract/index.ts';
import type { SendEntry } from '../../../daemon/lib/attempts/rules.ts';
import { projectAttemptFate } from '../../../daemon/lib/attempts/fate-projection.ts';

const at = instantFromEpochMs(1800000000000);
const entry = (phase: 'proven' | 'unconfirmed' | 'refused' | 'handed' = 'proven'): SendEntry => ({
  sendId: 'invented-send',
  projectionPending: true,
  order: ['mcp-channel'],
  attempts: [
    {
      n: 1,
      channel: 'mcp-channel',
      phase,
      at,
      ...(phase === 'proven' ? { recordId: 'invented-record' } : {}),
    },
  ],
});
function world() {
  let row: LedgerRecord | undefined = {
    sendId: 'invented-send',
    owner: 'tail',
    acceptedAt: String(at),
    acceptedTurn: 0,
    path: 'channel',
    message: 'Invented words.',
    fate: 'accepted',
    senderKind: 'agent',
    from: 'invented-sender',
  };
  const patches: SendSettlement[] = [];
  const trace: string[] = [];
  let failNotice = false;
  let failSettle = false;
  let returned = true;
  const deps = {
    row: async () => row,
    settle: async (patch: SendSettlement) => {
      if (failSettle) throw new Error('invented full disk');
      patches.push(patch);
      trace.push(`write ${patch.fate ?? 'notice'}`);
      if (row !== undefined) row = { ...row, ...patch };
      return row;
    },
    evidence: async () => ({
      key: 'invented-record',
      harness: 'invented-harness',
      kind: 'chat.user' as const,
      proof: 'normal-user-record' as const,
      observedAt: at,
      shapeVersion: 1,
      matchedTurn: 0,
      tier: 'queue-file-id' as const,
    }),
    aliases: async () => ['invented-old-proof'],
    received: () => {
      trace.push('received');
    },
    broken: () => {
      trace.push('broken');
    },
    notify: async (from: string, sendId: string, _row: LedgerRecord) => {
      trace.push(`notice ${from} ${sendId}`);
      if (failNotice) throw new Error('invented notice failure');
    },
    arrived: async (from: string, sendId: string, _row: LedgerRecord) => {
      trace.push(`arrived ${from} ${sendId}`);
      if (failNotice) throw new Error('invented notice failure');
    },
    returnRefused: async () => {
      trace.push('return');
      return returned;
    },
  };
  return {
    deps,
    patches,
    trace,
    row: () => row,
    change: (patch: Partial<LedgerRecord>) => {
      row = { ...row!, ...patch };
    },
    missing: () => {
      row = undefined;
    },
    failNotice: (value: boolean) => {
      failNotice = value;
    },
    failSettle: (value: boolean) => {
      failSettle = value;
    },
    returned: (value: boolean) => {
      returned = value;
    },
  };
}

test('a canonical committed proof settles delivered and only then clears the channel outbox', async () => {
  const w = world();
  w.change({
    evidenceAliases: ['invented-earlier-name'],
    noticesOwed: [{ from: 'invented-sender', sendId: 'invented-send' }],
  });
  expect(await projectAttemptFate(entry(), w.deps)).toBe(true);
  expect(w.row()?.fate).toBe('delivered');
  expect(w.row()?.evidence?.key).toBe('invented-record');
  expect(w.row()?.evidenceAliases).toEqual(['invented-earlier-name', 'invented-old-proof']);
  expect(w.row()?.noticesOwed).toBeUndefined();
  expect(w.trace).toEqual(['write delivered', 'received']);
  await projectAttemptFate(entry(), w.deps);
  expect(w.patches).toHaveLength(1);
});

test('uncertainty commits the fate and notice debt together, never grants retry, and marks the native channel broken', async () => {
  const w = world();
  await projectAttemptFate(entry('unconfirmed'), w.deps);
  expect(w.patches[0]?.fate).toBe('unaccounted');
  expect(w.patches[0]?.retryable).toBe(false);
  expect(w.patches[0]?.noticesOwed).toEqual([{ from: 'invented-sender', sendId: 'invented-send' }]);
  expect(w.row()?.noticesOwed).toBeUndefined();
  expect(w.trace).toEqual(['write unaccounted', 'broken', 'notice invented-sender invented-send', 'write notice']);
  await projectAttemptFate(entry('unconfirmed'), w.deps);
  expect(w.trace.filter(line => line.startsWith('notice '))).toHaveLength(1);
});

test('an interrupted notice stays owed and retries under the same existing idempotency key', async () => {
  const w = world();
  w.failNotice(true);
  await expect(projectAttemptFate(entry('unconfirmed'), w.deps)).rejects.toThrow('notice failure');
  expect(w.row()?.noticesOwed).toHaveLength(1);
  w.failNotice(false);
  await projectAttemptFate(entry('unconfirmed'), w.deps);
  expect(w.trace.filter(line => line.startsWith('notice '))).toEqual([
    'notice invented-sender invented-send',
    'notice invented-sender invented-send',
  ]);
  expect(w.row()?.noticesOwed).toBeUndefined();
});

test('a late proof corrects an uncertain fate without sending a second failure notice', async () => {
  const w = world();
  await projectAttemptFate(entry('unconfirmed'), w.deps);
  await projectAttemptFate(entry('proven'), w.deps);
  expect(w.row()?.fate).toBe('delivered');
  expect(w.row()?.unaccountedReason).toBeUndefined();
  expect(w.trace.filter(line => line.startsWith('notice '))).toHaveLength(1);
});

test('a late proof tells each sender once that it did arrive, and a correction that fails stays owed', async () => {
  const w = world();
  await projectAttemptFate(entry('unconfirmed'), w.deps);
  w.failNotice(true);
  await expect(projectAttemptFate(entry('proven'), w.deps)).rejects.toThrow('notice failure');
  expect(w.row()?.fate).toBe('delivered');
  expect(w.row()?.noticesOwed).toEqual([{ from: 'invented-sender', sendId: 'invented-send' }]);
  w.failNotice(false);
  await projectAttemptFate(entry('proven'), w.deps);
  await projectAttemptFate(entry('proven'), w.deps);
  expect(w.trace.filter(line => line.startsWith('arrived '))).toEqual([
    'arrived invented-sender invented-send',
    'arrived invented-sender invented-send',
  ]);
  expect(w.row()?.noticesOwed).toBeUndefined();
  // Proven at once, or a person's own: nobody is told.
  const first = world();
  await projectAttemptFate(entry('proven'), first.deps);
  const human = world();
  human.change({ senderKind: 'human', from: undefined });
  await projectAttemptFate(entry('unconfirmed'), human.deps);
  await projectAttemptFate(entry('proven'), human.deps);
  expect([...first.trace, ...human.trace].filter(line => line.startsWith('arrived '))).toEqual([]);
});

test('a failed public write performs no effect and leaves projection debt with its owner', async () => {
  const w = world();
  w.failSettle(true);
  await expect(projectAttemptFate(entry(), w.deps)).rejects.toThrow('full disk');
  expect(w.trace).toEqual([]);
  expect(w.row()?.fate).toBe('accepted');
});

test('only an explicit refusal may return to Mailbox and a blocked return keeps its debt', async () => {
  const w = world();
  w.returned(false);
  expect(await projectAttemptFate(entry('refused'), w.deps)).toBe(false);
  w.returned(true);
  expect(await projectAttemptFate(entry('refused'), w.deps)).toBe(true);
  expect(w.trace).toEqual(['return', 'return']);
  expect(w.patches).toEqual([]);
  w.change({ owner: 'mailbox' });
  expect(await projectAttemptFate(entry('refused'), w.deps)).toBe(true);
  await expect(projectAttemptFate(entry('unconfirmed'), w.deps)).rejects.toThrow();
});

test('missing rows or missing canonical proof retain debt; an unfinished attempt projects nothing', async () => {
  const w = world();
  expect(await projectAttemptFate(entry('handed'), w.deps)).toBe(false);
  const proofless = { ...entry(), attempts: [{ ...entry().attempts[0]!, recordId: undefined }] };
  await expect(projectAttemptFate(proofless, w.deps)).rejects.toThrow();
  w.missing();
  await expect(projectAttemptFate(entry(), w.deps)).rejects.toThrow();
  expect(w.trace).toEqual([]);
});

test('a person or daemon owes no peer notice, and another channel is never marked broken', async () => {
  const w = world();
  w.change({ senderKind: 'human', from: undefined });
  const protocol = {
    ...entry('unconfirmed'),
    attempts: [{ ...entry('unconfirmed').attempts[0]!, channel: 'app-server' as const }],
  };
  await projectAttemptFate(protocol, w.deps);
  expect(w.row()?.fate).toBe('unaccounted');
  expect(w.trace).toEqual(['write unaccounted']);
});

test('a repaired delivered row never moves back to uncertainty, and cancelled rows change only on proof', async () => {
  const w = world();
  await projectAttemptFate(entry(), w.deps);
  await projectAttemptFate(entry('unconfirmed'), w.deps);
  expect(w.row()?.fate).toBe('delivered');
  const cancelled = world();
  cancelled.change({ fate: 'cancelled' });
  expect(await projectAttemptFate(entry('unconfirmed'), cancelled.deps)).toBe(true);
  expect(cancelled.trace).toEqual([]);
  await projectAttemptFate(entry(), cancelled.deps);
  expect(cancelled.row()?.fate).toBe('delivered');
});

test('a merged batch owes each original sender and queue id, and a late proof stops the remaining notices', async () => {
  const w = world();
  w.change({
    batch: [
      { from: 'invented-first', queueId: 'invented-q1' },
      { from: 'invented-second', queueId: 'invented-q2' },
    ],
  });
  await projectAttemptFate(entry('unconfirmed'), {
    ...w.deps,
    notify: async (from, sendId, row) => {
      await w.deps.notify(from, sendId, row);
      await projectAttemptFate(entry('proven'), w.deps);
    },
  });
  expect(w.patches[0]?.noticesOwed).toEqual([
    { from: 'invented-first', sendId: 'invented-q1' },
    { from: 'invented-second', sendId: 'invented-q2' },
  ]);
  expect(w.trace.filter(line => line.startsWith('notice '))).toEqual(['notice invented-first invented-q1']);
  expect(w.row()?.fate).toBe('delivered');
  expect(w.row()?.noticesOwed).toBeUndefined();
});

test('an agent row without a sender produces no invented notice recipient', async () => {
  const w = world();
  w.change({ from: undefined });
  await projectAttemptFate(entry('unconfirmed'), w.deps);
  expect(w.trace).toEqual(['write unaccounted', 'broken']);
  expect(w.row()?.noticesOwed).toBeUndefined();
});

test('a different published canonical record or failed alias publication keeps projection debt', async () => {
  const w = world();
  await projectAttemptFate(entry(), w.deps);
  w.change({ evidence: { ...w.row()!.evidence!, key: 'invented-other-record' } });
  await expect(projectAttemptFate(entry(), w.deps)).rejects.toThrow('different consumed record');
  w.change({ evidence: { ...w.row()!.evidence!, key: 'invented-record' } });
  await expect(
    projectAttemptFate(entry(), {
      ...w.deps,
      aliases: async () => ['invented-new-alias'],
      settle: async () => undefined,
    }),
  ).rejects.toThrow('aliases could not be published');
  expect(w.row()?.evidenceAliases).toEqual(['invented-old-proof']);
  expect(w.trace.filter(line => line === 'received')).toHaveLength(1);
});

test('a member told by another look meanwhile is skipped, and a row that left its fate keeps the projection debt', async () => {
  const w = world();
  w.change({
    batch: [
      { from: 'invented-first', queueId: 'invented-q1' },
      { from: 'invented-second', queueId: 'invented-q2' },
    ],
  });
  await projectAttemptFate(entry('unconfirmed'), {
    ...w.deps,
    notify: async (from, sendId, row) => {
      await w.deps.notify(from, sendId, row);
      // Another look paid both while this one waited for the first.
      w.change({ noticesOwed: undefined });
    },
  });
  expect(w.trace.filter(line => line.startsWith('notice '))).toEqual(['notice invented-first invented-q1']);

  const moved = world();
  await expect(
    projectAttemptFate(entry('unconfirmed'), {
      ...moved.deps,
      notify: async () => moved.change({ fate: 'cancelled' }),
    }),
  ).rejects.toThrow('lost its public row');
});
