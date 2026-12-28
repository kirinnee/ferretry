import { expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import {
  foldQueue,
  KeyedSerialExecutor,
  parseSessionId,
  type LedgerRecord,
  type QueueEvent,
  type SendSettlement,
} from '../../../contract/index.ts';
import { projectAttemptFate } from '../../../daemon/lib/attempts/fate-projection.ts';
import { RetrySends } from '../../../daemon/lib/attempts/retry-sends.ts';
import { SessionQueueService } from '../../../daemon/lib/queue/service.ts';
import type { SendEntry } from '../../../daemon/lib/attempts/rules.ts';

function world() {
  const id = parseSessionId('invented-remote');
  const clock = fixedClock();
  const rows: LedgerRecord[] = [
    {
      sendId: 'invented-original',
      owner: 'tail',
      message: 'Invented words.',
      acceptedAt: clock.now(),
      acceptedTurn: 0,
      path: 'native-inline',
      fate: 'accepted',
      senderKind: 'agent',
      from: 'invented-sender',
    },
  ];
  const writes: SendSettlement[] = [];
  const notices: string[] = [];
  const entry: SendEntry = {
    sendId: 'invented-original',
    order: ['app-server'],
    projectionPending: true,
    attempts: [
      {
        n: 1,
        channel: 'app-server',
        phase: 'refused',
        reason: 'the remote runtime proved no byte left',
        at: clock.now(),
      },
    ],
  };
  const deps = {
    row: async () => rows[0],
    settle: async (patch: SendSettlement) => {
      writes.push(patch);
      rows[0] = { ...rows[0]!, ...patch };
      return rows[0];
    },
    evidence: async () => {
      throw new Error('no positive evidence belongs to a refusal');
    },
    aliases: async () => [],
    received: () => {
      throw new Error('a refusal is no receipt');
    },
    broken: () => {},
    notify: async (_sender: string, sendId: string) => {
      notices.push(sendId);
    },
    arrived: async () => {},
    returnRefused: async () => false,
    remoteRefused: async () => true,
  };
  return { id, rows, entry, deps, writes, notices, clock };
}

test('a proven remote refusal publishes not-delivered once and completes the projection without an old-path return', async () => {
  const w = world();
  expect(await projectAttemptFate(w.entry, w.deps)).toBe(true);
  expect(w.rows[0]).toMatchObject({ owner: 'tail', fate: 'timed_out', retryable: true });
  expect(w.rows[0]?.evidence).toBeUndefined();
  await projectAttemptFate(w.entry, w.deps);
  expect(w.writes.filter(patch => patch.fate === 'timed_out')).toHaveLength(1);
  expect(w.notices).toEqual(['invented-original']);
});

test('a person retries a proven refusal without force under one new normal-door id; a second press never delivers twice', async () => {
  const w = world();
  w.rows[0] = { ...w.rows[0]!, fate: 'timed_out', retryable: true };
  const events: QueueEvent[] = [];
  const queue = new SessionQueueService({
    clock: w.clock,
    serial: new KeyedSerialExecutor(),
    store: {
      messages: async () => foldQueue(events),
      append: async (_id, event) => {
        events.push(event);
      },
    },
  });
  let deliveries = 0;
  let minted = 0;
  const retries = new RetrySends({
    queue,
    ledger: { list: async () => w.rows },
    serial: new KeyedSerialExecutor(),
    mint: () => `invented-child-${++minted}`,
    admit: async () => w.rows[0]!,
    submit: async (id, source, sendId) => {
      const accepted = await queue.enqueue(id, {
        id: sendId,
        retryOf: source.sendId,
        sender: 'agent',
        from: source.from,
        text: source.message,
      });
      if (accepted.created) deliveries += 1;
      w.rows.push({ ...source, sendId, retryOf: source.sendId, fate: 'accepted', retryable: undefined });
    },
  });
  const first = await retries.retry(w.id, 'invented-original', false);
  expect(first?.kind).toBe('main');
  expect(await retries.retry(w.id, 'invented-original', false)).toEqual(first);
  expect(deliveries).toBe(1);
  expect(minted).toBe(1);
  expect(w.rows[0]).toMatchObject({ fate: 'timed_out', retryable: true });
});
