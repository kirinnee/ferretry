import { expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import {
  defaultSendTrackerSettings,
  KeyedSerialExecutor,
  type LedgerRecord,
  type ObservedHumanInput,
  parseSessionId,
  type SendEvidence,
  type SendEvidenceReading,
} from '../../../contract/index.ts';
import { SendTracker, type SendTrackerPorts } from '../../../daemon/lib/delivery/tracker.ts';
import type { SendProofGate } from '../../../daemon/lib/attempts/proof-gate.ts';
import { trackerRows } from '../../../daemon/lib/attempts/tracker-view.ts';

const id = parseSessionId('invented-ferret');
const base = 1_800_000_000_000;
const at = (ms: number) => instantFromEpochMs(base + ms);
const row = (sendId: string, change: Partial<LedgerRecord> = {}): LedgerRecord => ({
  sendId,
  acceptedAt: at(0),
  acceptedTurn: 0,
  path: 'direct',
  message: 'Invented words.',
  matchText: 'Invented words.',
  fate: 'accepted',
  senderKind: 'human',
  attempt: 1,
  attemptAt: at(0),
  ...change,
});
const input: ObservedHumanInput = {
  harness: 'claude',
  text: 'Invented words.',
  proof: 'normal-user-record',
  observedAt: at(1),
  proofKey: 'old-proof-key',
  shapeVersion: 1,
};
const evidence: SendEvidence = {
  key: 'canonical-record',
  harness: 'claude',
  kind: 'chat.user',
  proof: 'normal-user-record',
  observedAt: at(1),
  shapeVersion: 1,
  matchedTurn: 0,
  tier: 'exact-text',
};

function world(proofs?: SendProofGate) {
  const rows = new Map<string, LedgerRecord>();
  const scheduled: number[] = [];
  const retyped: string[] = [];
  const notices: string[] = [];
  let now = 100;
  let reading: SendEvidenceReading = { readable: true, inputs: [input] };
  let reads = 0;
  let read = async () => reading;
  const ports: SendTrackerPorts = {
    ledger: {
      list: async () => trackerRows([...rows.values()]),
      settle: async (_id, sendId, patch) => {
        const current = rows.get(sendId);
        if (current === undefined) return undefined;
        const next: Record<string, unknown> = { ...current, ...patch };
        for (const key of Object.keys(patch)) if (patch[key as keyof typeof patch] === undefined) delete next[key];
        rows.set(sendId, next as unknown as LedgerRecord);
        return next as unknown as LedgerRecord;
      },
    },
    evidence: {
      read: async () => {
        reads += 1;
        return await read();
      },
    },
    ...(proofs === undefined ? {} : { proofs }),
    terminal: {
      observe: async () => ({ alive: true, dead: false, promptReady: true, activeWork: false }),
      heldAt: async () => undefined,
    },
    repository: {
      read: async () => ({ id, status: 'running', turn: 0, mode: 'auto', harness: 'claude' }),
      journal: async () => undefined,
    },
    attempts: {
      reattempt: async (_id, sendId) => {
        retyped.push(sendId);
        const next = { ...rows.get(sendId)!, untyped: false, attempt: 2, attemptAt: at(now) };
        rows.set(sendId, next);
        return next;
      },
      resubmit: async () => undefined,
    },
    notifier: {
      notify: async sender => {
        notices.push(sender);
      },
    },
    alarm: { stuck: async () => undefined },
    channel: {
      claimedAt: () => undefined,
      writeBudgetMs: 0,
      bootedAt: base,
      received: () => undefined,
      broken: () => false,
      fallBackToTyping: async () => undefined,
    },
    scheduler: {
      schedule: (_id, delay) => {
        scheduled.push(delay);
      },
      cancelAll: () => undefined,
    },
    roster: { sessions: () => [] },
    serial: new KeyedSerialExecutor(),
    clock: { now: () => at(now) },
  };
  const tracker = new SendTracker(ports, {
    ...defaultSendTrackerSettings,
    deadlinesMs: { human: [10, 10], agent: [10, 10], daemon: [10] },
    holdLimitMs: 1_000,
    busyExtensionMs: 10,
    untypedLookMs: 10,
    channelReceiptMs: 10,
  });
  return {
    rows,
    tracker,
    scheduled,
    retyped,
    notices,
    now: (ms: number) => {
      now = ms;
    },
    reading: (value: SendEvidenceReading) => {
      reading = value;
    },
    read: (value: typeof read) => {
      read = value;
    },
    reads: () => reads,
  };
}

test('withheld positive evidence past its deadline is held, never retried; the existing ceiling ends it unconfirmed', async () => {
  const w = world(async () => ({ claimed: new Set(), delivered: new Map([['a', null]]) }));
  w.rows.set('a', row('a'));
  w.rows.set('b', row('b', { owner: 'tail', fate: 'unaccounted' }));
  await w.tracker.check(id);
  expect(w.rows.get('a')?.fate).toBe('accepted');
  expect(w.retyped).toEqual([]);
  expect(w.scheduled.at(-1)).toBe(10);
  w.now(1_001);
  await w.tracker.check(id);
  expect(w.rows.get('a')?.fate).toBe('unaccounted');
  expect(w.retyped).toEqual([]);
});

test('untyped rows bypass withholding and take their normal first-typing path', async () => {
  const w = world(async () => ({ claimed: new Set(), delivered: new Map([['a', null]]) }));
  w.rows.set('a', row('a', { untyped: true }));
  w.rows.set('b', row('b', { owner: 'tail' }));
  w.reading({ readable: true, inputs: [] });
  await w.tracker.check(id);
  expect(w.retyped).toEqual(['a']);
});

test('withheld queue observations retain both queued fates and the earliest follow-up without retyping either', async () => {
  const w = world(async () => ({
    claimed: new Set(),
    delivered: new Map([
      ['a', null],
      ['b', null],
    ]),
  }));
  w.rows.set('a', row('a'));
  w.rows.set('b', row('b', { message: 'Different invented words.', matchText: 'Different invented words.' }));
  w.rows.set('tail', row('tail', { owner: 'tail' }));
  w.reading({
    readable: true,
    inputs: [
      { ...input, proof: 'native-queue-hold' },
      { ...input, proof: 'native-queue-hold', proofKey: 'invented-second-hold', text: 'Different invented words.' },
    ],
  });
  await w.tracker.check(id);
  expect(w.rows.get('a')?.fate).toBe('queued');
  expect(w.rows.get('b')?.fate).toBe('queued');
  expect(w.scheduled.at(-1)).toBe(10);
  expect(w.retyped).toEqual([]);
});

test('no record means the ordinary absence path, even when a Tail send is in the same cohort', async () => {
  const w = world(async () => ({ claimed: new Set(), delivered: new Map() }));
  w.rows.set('a', row('a'));
  w.rows.set('b', row('b', { owner: 'tail' }));
  w.reading({ readable: true, inputs: [] });
  await w.tracker.check(id);
  expect(w.retyped).toEqual(['a']);
  expect(w.rows.get('b')?.fate).toBe('accepted');
});

test('canonical evidence and its old name remain claimed after restart and after the mixed cohort ends', async () => {
  const w = world(async () => ({
    claimed: new Set(['canonical-record', 'old-proof-key']),
    delivered: new Map([['a', { evidence, aliases: ['old-proof-key'] }]]),
  }));
  w.rows.set('a', row('a'));
  w.rows.set('b', row('b', { owner: 'tail', fate: 'delivered' }));
  await w.tracker.check(id);
  expect(w.rows.get('a')).toMatchObject({ fate: 'delivered', evidence, evidenceAliases: ['old-proof-key'] });
  const restarted = world();
  for (const [key, value] of w.rows) restarted.rows.set(key, JSON.parse(JSON.stringify(value)) as LedgerRecord);
  restarted.rows.set('third', row('third'));
  await restarted.tracker.check(id);
  expect(restarted.rows.get('third')?.fate).not.toBe('delivered');
});

test('Tail rows bypass the old tracker, while its existing notice-debt pass still pays their notices', async () => {
  const w = world();
  w.rows.set(
    'b',
    row('b', {
      owner: 'tail',
      fate: 'unaccounted',
      senderKind: 'agent',
      noticesOwed: [{ from: 'invented-peer', sendId: 'b' }],
    }),
  );
  await w.tracker.check(id);
  expect(w.notices).toEqual(['invented-peer']);
  expect(w.rows.get('b')?.noticesOwed).toBeUndefined();
  expect(w.retyped).toEqual([]);
});

test('a broken gate is doubt while Tail ownership exists, and ordinary behavior for Mailbox-only records', async () => {
  const broken: SendProofGate = async () => {
    throw new Error('invented read failure');
  };
  const mixed = world(broken);
  mixed.rows.set('a', row('a'));
  mixed.rows.set('b', row('b', { owner: 'tail' }));
  await mixed.tracker.check(id);
  expect(mixed.rows.get('a')?.fate).toBe('accepted');
  expect(mixed.retyped).toEqual([]);
  const ordinary = world(broken);
  ordinary.rows.set('a', row('a'));
  await ordinary.tracker.check(id);
  expect(ordinary.rows.get('a')?.fate).toBe('delivered');
});

test('nobody passing a callback preserves ordinary rows, outcomes, retries, scheduled delays and read counts', async () => {
  const ordinary = world();
  const absent = world(async () => undefined);
  for (const w of [ordinary, absent]) {
    w.rows.set('delivered', row('delivered'));
    await w.tracker.check(id);
    w.rows.set(
      'absent',
      row('absent', { message: 'Different invented words.', matchText: 'Different invented words.' }),
    );
    w.reading({ readable: true, inputs: [] });
    await w.tracker.check(id);
    w.now(1001);
    await w.tracker.check(id);
  }
  expect([...absent.rows]).toEqual([...ordinary.rows]);
  expect(absent.retyped).toEqual(ordinary.retyped);
  expect(absent.scheduled).toEqual(ordinary.scheduled);
  expect(absent.notices).toEqual(ordinary.notices);
  expect(absent.reads()).toBe(ordinary.reads());
});

for (const withheld of [true, false])
  test(`a channel's fresh read applies the same canonical gate: withheld=${withheld}`, async () => {
    let gates = 0;
    const w = world(async () =>
      ++gates === 1
        ? undefined
        : {
            claimed: new Set(['old-proof-key']),
            delivered: new Map([['a', withheld ? null : { evidence, aliases: ['old-proof-key'] }]]),
          },
    );
    w.rows.set('a', row('a', { path: 'channel' }));
    w.rows.set('tail', row('tail', { owner: 'tail' }));
    let reads = 0;
    w.read(async () => ({ readable: true, inputs: ++reads === 1 ? [] : [input] }));
    await w.tracker.check(id);
    expect(gates).toBe(2);
    expect(w.retyped).toEqual([]);
    expect(w.rows.get('a')?.fate).toBe(withheld ? 'accepted' : 'delivered');
    if (!withheld) expect(w.rows.get('a')?.evidenceAliases).toEqual(['old-proof-key']);
  });

test('passive Tracker projection never changes durable owners, public row identity, or ordinary rows', () => {
  const mailbox = row('mailbox');
  const tail = row('tail', { owner: 'tail' });
  const passive = row('passive', { owner: 'tail', passive: true });
  const view = trackerRows([mailbox, tail, passive]);
  expect(view[0]).toBe(mailbox);
  expect(view[1]).toEqual({ ...tail, passive: true });
  expect(view[2]).toBe(passive);
  expect(tail.passive).toBeUndefined();
  expect(tail.owner).toBe('tail');
});
