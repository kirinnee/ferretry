import { expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import {
  foldQueue,
  KeyedSerialExecutor,
  parseSessionId,
  type LedgerRecord,
  type QueueEvent,
} from '../../../contract/index.ts';
import { SessionQueueService } from '../../../daemon/lib/queue/service.ts';
import { RetrySends, retryChildView } from '../../../daemon/lib/attempts/retry-sends.ts';

function world() {
  const id = parseSessionId('invented-recipient');
  const clock = fixedClock();
  const rows: LedgerRecord[] = [
    {
      sendId: 'invented-original',
      owner: 'tail',
      acceptedAt: clock.now(),
      acceptedTurn: 0,
      path: 'channel',
      message: 'Invented sender banner\nInvented words.',
      senderKind: 'agent',
      from: 'invented-sender',
      fromName: 'Invented Sender',
      attachmentIds: ['invented-file'],
      fate: 'unaccounted',
      retryable: false,
    },
  ];
  const events: QueueEvent[] = [];
  const queue = new SessionQueueService({
    store: {
      messages: async () => foldQueue(events),
      append: async (_id, event) => {
        events.push(event);
      },
    },
    clock,
    serial: new KeyedSerialExecutor(),
  });
  let minted = 0;
  let submissions = 0;
  let crash = false;
  let main = false;
  let refuse = false;
  const create = () =>
    new RetrySends({
      ledger: { list: async () => rows },
      queue,
      serial: new KeyedSerialExecutor(),
      mint: () => `invented-child-${++minted}`,
      admit: async (_id, sendId) => {
        const row = rows.find(row => row.sendId === sendId)!;
        if (refuse || row.fate !== 'unaccounted') throw new Error('invented newer proof forbids retry');
        return row;
      },
      submit: async (ferret, source, sendId) => {
        submissions += 1;
        await queue.enqueue(ferret, {
          id: sendId,
          retryOf: source.sendId,
          sender: 'agent',
          from: source.from,
          fromName: source.fromName,
          by: source.by,
          text: source.message,
          attachmentIds: source.attachmentIds,
        });
        if (crash) throw new Error('invented crash after queue commit before Main');
        if (main) rows.push({ ...source, sendId, retryOf: source.sendId, fate: 'accepted' });
      },
    });
  return {
    id,
    rows,
    queue,
    create,
    events,
    minted: () => minted,
    submissions: () => submissions,
    crash: () => {
      crash = true;
    },
    main: () => {
      main = true;
    },
    refuse: () => {
      refuse = true;
    },
  };
}

test('two simultaneous presses accept one new queue child and preserve the original send', async () => {
  const w = world();
  const original = structuredClone(w.rows[0]);
  const retry = w.create();
  const [a, b] = await Promise.all([
    retry.retry(w.id, 'invented-original', true),
    retry.retry(w.id, 'invented-original', true),
  ]);
  expect(a).toEqual(b);
  expect(a?.kind).toBe('queue');
  expect(w.minted()).toBe(1);
  expect(w.submissions()).toBe(1);
  expect(w.events).toHaveLength(1);
  expect(w.rows).toEqual([original!]);
  expect(await w.queue.list(w.id)).toMatchObject([
    {
      id: 'invented-child-1',
      retryOf: 'invented-original',
      text: original!.message,
      from: original!.from,
      attachmentIds: original!.attachmentIds,
    },
  ]);
});

test('crash after enqueue before Main returns the existing child after restart and never submits another', async () => {
  const w = world();
  w.crash();
  await expect(w.create().retry(w.id, 'invented-original', true)).rejects.toThrow('after queue commit');
  const child = await w.create().retry(w.id, 'invented-original', true);
  expect(child?.kind).toBe('queue');
  expect(w.minted()).toBe(1);
  expect(w.submissions()).toBe(1);
  expect(w.events).toHaveLength(1);
});

test('an old proof arriving after the retry never becomes proof of the queue child', async () => {
  const w = world();
  const retry = w.create();
  const first = await retry.retry(w.id, 'invented-original', true);
  w.rows[0] = {
    ...w.rows[0]!,
    fate: 'delivered',
    evidence: {
      key: 'invented-old-record',
      harness: 'claude',
      kind: 'chat.user',
      proof: 'normal-user-record',
      observedAt: fixedClock().now(),
      shapeVersion: 1,
      matchedTurn: 0,
      tier: 'queue-file-id',
    },
  };
  expect(await retry.retry(w.id, 'invented-original', false)).toEqual(first);
  const view = retryChildView(first!);
  expect(view).toMatchObject({ sendId: 'invented-child-1', path: 'direct', fate: 'accepted' });
  expect(view.evidence).toBeUndefined();
  expect(view.attempt).toBeUndefined();
  expect(w.submissions()).toBe(1);
});

test('the same id in Queue and Main is one child and the actual Main view wins', async () => {
  const w = world();
  w.main();
  const retry = w.create();
  const child = await retry.retry(w.id, 'invented-original', true);
  expect(child?.kind).toBe('main');
  expect(retryChildView(child!).sendId).toBe('invented-child-1');
  expect(await retry.retry(w.id, 'invented-original', true)).toEqual(child);
  expect(w.minted()).toBe(1);
});

test('ordinary rows fall through, and a non-explicit or newly refused retry mints nothing', async () => {
  const ordinary = world();
  ordinary.rows[0] = { ...ordinary.rows[0]!, owner: 'mailbox' };
  expect(await ordinary.create().retry(ordinary.id, 'invented-original', true)).toBeUndefined();
  const w = world();
  await expect(w.create().retry(w.id, 'invented-original', false)).rejects.toThrow('may still have landed');
  w.refuse();
  await expect(w.create().retry(w.id, 'invented-original', true)).rejects.toThrow('newer proof');
  expect(w.minted()).toBe(0);
  expect(w.submissions()).toBe(0);
  expect(ordinary.minted()).toBe(0);
});

test('contradictory existing children never select one or mint another', async () => {
  const w = world();
  w.rows.push(
    { ...w.rows[0]!, sendId: 'invented-child-a', retryOf: 'invented-original' },
    { ...w.rows[0]!, sendId: 'invented-child-b', retryOf: 'invented-original' },
  );
  await expect(w.create().retry(w.id, 'invented-original', true)).rejects.toThrow('more than one retry');
  expect(w.minted()).toBe(0);
  expect(w.submissions()).toBe(0);
});

test('a cancelled or uncertain queue child keeps its own fate and never borrows the original evidence', async () => {
  const w = world();
  const child = await w.create().retry(w.id, 'invented-original', true);
  if (child?.kind !== 'queue') throw new Error('invented queue child missing');
  for (const [state, fate] of [
    ['cancelled', 'cancelled'],
    ['failed', 'unaccounted'],
    ['unconfirmed', 'unaccounted'],
  ] as const) {
    const view = retryChildView({ kind: 'queue', message: { ...child.message, state } });
    expect(view.fate).toBe(fate);
    expect(view.evidence).toBeUndefined();
    expect(view.sendId).toBe(child.message.id);
  }
});

test('a fresh admission that changed the owner cannot mint or submit a retry', async () => {
  const w = world();
  let minted = 0;
  let submitted = 0;
  const retry = new RetrySends({
    ledger: { list: async () => w.rows },
    queue: w.queue,
    serial: new KeyedSerialExecutor(),
    mint: () => {
      minted += 1;
      return 'invented-child';
    },
    admit: async () => ({ ...w.rows[0]!, owner: 'mailbox' }),
    submit: async () => {
      submitted += 1;
    },
  });
  await expect(retry.retry(w.id, 'invented-original', true)).rejects.toThrow('no longer grants');
  expect(minted).toBe(0);
  expect(submitted).toBe(0);
});
