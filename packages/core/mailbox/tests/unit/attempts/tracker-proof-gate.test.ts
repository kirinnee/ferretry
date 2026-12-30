import { expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import {
  defaultSendTrackerSettings,
  KeyedSerialExecutor,
  type LedgerRecord,
  type ObservedHumanInput,
  parseSessionId,
  turnFileInstruction,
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
  const callbacks: Array<() => void> = [];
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
      arrived: async () => undefined,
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
      schedule: (_id, delay, callback) => {
        scheduled.push(delay);
        callbacks.push(callback);
      },
      cancelAll: () => undefined,
    },
    roster: { sessions: () => [] },
    serial: new KeyedSerialExecutor(),
    clock: { now: () => at(now) },
    after: () => () => {},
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
    ports,
    callbacks,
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

test('expiry fresh-read withholds ambiguous current and other rows before delivery or retype', async () => {
  for (const currentNull of [true, false]) {
    let gates = 0;
    const w = world(async () =>
      ++gates === 1
        ? undefined
        : {
            claimed: new Set(['old-proof-key', 'other-proof-key']),
            delivered: new Map([
              ['a', currentNull ? null : { evidence, aliases: ['old-proof-key'] }],
              ['other', null],
            ]),
          },
    );
    w.rows.set('a', row('a'));
    w.rows.set('other', row('other', { message: 'Other invented words.', matchText: 'Other invented words.' }));
    w.rows.set('tail', row('tail', { owner: 'tail' }));
    let reads = 0;
    w.read(async () => ({
      readable: true,
      inputs: ++reads === 1 ? [] : [input, { ...input, text: 'Other invented words.', proofKey: 'other-proof-key' }],
    }));
    await w.tracker.check(id);
    expect(gates).toBeGreaterThanOrEqual(2);
    expect(w.rows.get('a')?.fate).toBe(currentNull ? 'accepted' : 'delivered');
    expect(w.rows.get('other')?.fate).toBe('accepted');
    expect(w.rows.get('other')?.evidence).toBeUndefined();
    expect(w.retyped).toEqual([]);
  }
});

test('expiry fresh-read publishes only canonical assigned evidence and its explicit aliases', async () => {
  let gates = 0;
  const w = world(async () =>
    ++gates === 1
      ? undefined
      : {
          claimed: new Set(['old-proof-key']),
          delivered: new Map([['a', { evidence, aliases: ['old-proof-key'] }]]),
        },
  );
  w.rows.set('a', row('a'));
  w.rows.set('tail', row('tail', { owner: 'tail' }));
  let reads = 0;
  w.read(async () => ({ readable: true, inputs: ++reads === 1 ? [] : [input] }));
  await w.tracker.check(id);
  expect(gates).toBe(2);
  expect(w.rows.get('a')).toMatchObject({
    fate: 'delivered',
    evidence: { key: 'canonical-record' },
    evidenceAliases: ['old-proof-key'],
  });
  expect(w.retyped).toEqual([]);
});

test('expiry fresh-read cannot reuse a previously consumed evidence alias', async () => {
  const w = world(async () => undefined);
  w.rows.set('a', row('a'));
  w.rows.set('used', row('used', { fate: 'delivered', evidence, evidenceAliases: ['old-proof-key'] }));
  let reads = 0;
  w.read(async () => ({ readable: true, inputs: ++reads === 1 ? [] : [input] }));
  await w.tracker.check(id);
  expect(w.rows.get('a')?.fate).toBe('accepted');
  expect(w.rows.get('a')?.evidence).toBeUndefined();
  expect(w.retyped).toEqual([]);
});

test('expiry fresh-read without a gate preserves ordinary outcomes, retries, reads and scheduling', async () => {
  for (const found of [true, false]) {
    const ordinary = world();
    const absent = world(async () => undefined);
    for (const w of [ordinary, absent]) {
      w.rows.set('a', row('a'));
      let reads = 0;
      w.read(async () => ({ readable: true, inputs: ++reads > 1 && found ? [input] : [] }));
      await w.tracker.check(id);
    }
    expect([...absent.rows]).toEqual([...ordinary.rows]);
    expect(absent.retyped).toEqual(ordinary.retyped);
    expect(absent.reads()).toBe(ordinary.reads());
    expect(absent.scheduled).toEqual(ordinary.scheduled);
    expect(absent.notices).toEqual(ordinary.notices);
    expect(ordinary.rows.get('a')?.fate).toBe(found ? 'delivered' : 'accepted');
    expect(ordinary.retyped).toEqual(found ? [] : ['a']);
  }
});

test('a timer setup failure during fresh evidence cannot retype, and a later exact receipt still settles once', async () => {
  const w = world();
  w.rows.set('a', row('a'));
  let finish = (_reading: SendEvidenceReading): void => {};
  const pending = new Promise<SendEvidenceReading>(resolve => {
    finish = resolve;
  });
  let reads = 0;
  w.read(async () => (++reads === 1 ? { readable: true, inputs: [] } : await pending));
  Object.assign(w.ports, {
    after: () => {
      throw new Error('invented timer setup failure');
    },
  });
  await expect(w.tracker.check(id)).rejects.toThrow('invented timer setup failure');
  expect(w.rows.get('a')).toMatchObject({ fate: 'accepted', attempt: 1 });
  expect(w.retyped).toEqual([]);
  finish({ readable: true, inputs: [] });
  await Promise.resolve();
  Object.assign(w.ports, { after: () => () => {} });
  w.read(async () => ({ readable: true, inputs: [input] }));
  await w.tracker.check(id);
  expect(w.rows.get('a')).toMatchObject({ fate: 'delivered', attempt: 1 });
  expect(w.retyped).toEqual([]);
});

test('an unreadable ledger after an uncertain retry preserves its new fate and never repeats the keys', async () => {
  const w = world();
  w.rows.set('a', row('a'));
  w.reading({ readable: true, inputs: [] });
  const list = w.ports.ledger.list;
  let unreadable = false;
  Object.assign(w.ports.ledger, {
    list: async () => {
      if (unreadable) throw new Error('invented ledger read failure');
      return await list(id);
    },
  });
  Object.assign(w.ports.attempts, {
    reattempt: async () => {
      w.retyped.push('a');
      w.rows.set('a', {
        ...w.rows.get('a')!,
        attempt: 2,
        attemptAt: at(100),
        fate: 'unaccounted',
        unaccountedReason: 'landing_unconfirmed',
      });
      unreadable = true;
      throw new Error('invented lost typing answer');
    },
  });
  await w.tracker.check(id);
  expect(w.rows.get('a')).toMatchObject({ fate: 'unaccounted', attempt: 2 });
  expect(w.notices).toEqual([]);
  expect(w.retyped).toEqual(['a']);
  unreadable = false;
  w.reading({ readable: true, inputs: [{ ...input, observedAt: at(101) }] });
  await w.tracker.check(id);
  expect(w.rows.get('a')).toMatchObject({ fate: 'delivered', attempt: 2 });
  expect(w.retyped).toEqual(['a']);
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

test('a scheduled failed ledger read is caught and schedules a later look that can still prove delivery', async () => {
  const w = world();
  w.rows.set('a', row('a'));
  const list = w.ports.ledger.list;
  Object.assign(w.ports.ledger, {
    list: async () => {
      throw new Error('invented disk read failure');
    },
  });
  w.tracker.track(id);
  w.callbacks[0]!();
  await Bun.sleep(0);
  expect(w.rows.get('a')?.fate).toBe('accepted');
  expect(w.callbacks.length).toBeGreaterThan(1);
  Object.assign(w.ports.ledger, { list });
  w.callbacks.at(-1)!();
  await Bun.sleep(0);
  expect(w.rows.get('a')?.fate).toBe('delivered');
  expect(w.retyped).toEqual([]);
});

test('the boot walk catches one broken ledger and continues to the next ferret', async () => {
  const w = world();
  w.rows.set('a', row('a'));
  const list = w.ports.ledger.list;
  let reads = 0;
  Object.assign(w.ports.ledger, {
    list: async () => {
      if (++reads === 1) throw new Error('invented first read failure');
      return await list(id);
    },
  });
  Object.assign(w.ports.roster, { sessions: () => [id, parseSessionId('invented-other')] });
  const disarm = w.tracker.arm();
  await Bun.sleep(0);
  disarm();
  expect(w.rows.get('a')?.fate).toBe('delivered');
  expect(reads).toBeGreaterThan(2);
  expect(w.retyped).toEqual([]);
});

test('a failed notice acknowledgement retains its durable debt and retries on the next look', async () => {
  const w = world();
  w.rows.set(
    'a',
    row('a', { owner: 'tail', fate: 'unaccounted', noticesOwed: [{ from: 'invented-peer', sendId: 'a' }] }),
  );
  const settle = w.ports.ledger.settle;
  Object.assign(w.ports.ledger, {
    settle: async () => {
      throw new Error('invented notice write failure');
    },
  });
  await w.tracker.check(id);
  expect(w.rows.get('a')?.noticesOwed).toHaveLength(1);
  expect(w.scheduled.at(-1)).toBe(10);
  Object.assign(w.ports.ledger, { settle });
  await w.tracker.check(id);
  expect(w.rows.get('a')?.noticesOwed).toBeUndefined();
});

test('a channel fresh-read failure withholds fallback until a later canonical receipt can be read', async () => {
  const w = world();
  w.rows.set('a', row('a', { path: 'channel' }));
  let reads = 0;
  let fallbacks = 0;
  w.read(async () => {
    if (++reads === 1) return { readable: true, inputs: [] };
    throw new Error('invented fresh read failure');
  });
  Object.assign(w.ports.channel, {
    fallBackToTyping: async () => {
      fallbacks += 1;
    },
  });
  await w.tracker.check(id);
  expect(w.rows.get('a')?.fate).toBe('accepted');
  expect(fallbacks).toBe(0);
  w.read(async () => ({ readable: true, inputs: [{ ...input, channelSendId: 'a' }] }));
  await w.tracker.check(id);
  expect(w.rows.get('a')?.fate).toBe('delivered');
  expect(fallbacks).toBe(0);
});

for (const fate of ['accepted', 'unaccounted'] as const)
  test(`a failed ${fate} pointer Enter keeps its composer claim and never retypes its words`, async () => {
    const w = world();
    const pointer = turnFileInstruction('/invented/turns/turn-001.md');
    w.rows.set(
      'a',
      row('a', {
        fate,
        path: 'turn-file',
        matchText: pointer,
        turn: 1,
        ...(fate === 'unaccounted' ? { typedNotSent: true } : {}),
      }),
    );
    w.reading({ readable: true, inputs: [] });
    w.now(34_001);
    Object.assign(w.ports.terminal, { heldAt: async () => 'composer' });
    let presses = 0;
    Object.assign(w.ports.attempts, {
      resubmit: async () => {
        presses += 1;
        throw new Error('invented Enter failure');
      },
    });
    await w.tracker.check(id);
    expect(presses).toBeGreaterThan(0);
    expect(w.rows.get('a')?.matchText).toBe(pointer);
    expect(w.rows.get('a')?.fate).toBe('unaccounted');
    expect(w.rows.get('a')?.typedNotSent).toBe(true);
    expect(w.retyped).toEqual([]);
  });

test('a message the runner held and let go unsent is proven not sent at the next look, and never typed again', async () => {
  const w = world();
  const held = { fate: 'queued', queueProof: 'pane' } as const;
  w.rows.set('a', row('a', held));
  w.rows.set('b', row('b', held));
  // Taken by the runner at once, so the row never said "queued": the runner's word counts all the same.
  w.rows.set('c', row('c'));
  // Nothing was typed for this one yet: it is the queue's own to type, and no runner is asked about it.
  w.rows.set('d', row('d', { untyped: true }));
  w.reading({ readable: true, inputs: [] });
  const asked: string[] = [];
  Object.assign(w.ports.terminal, {
    neverSent: async (_id: string, sendId: string) => {
      asked.push(sendId);
      if (sendId === 'b') throw new Error('invented: the runner is off');
      return true;
    },
  });
  await w.tracker.check(id);
  // A second reading in the same look asks again about the two it let go; the one nothing was typed for never comes up.
  expect([...new Set(asked)].sort()).toEqual(['a', 'b', 'c']);
  expect(w.rows.get('a')).toMatchObject({ fate: 'timed_out', unaccountedReason: 'not_delivered' });
  expect(w.rows.get('b')?.fate).toBe('queued');
  expect(w.rows.get('c')).toMatchObject({ fate: 'timed_out', unaccountedReason: 'not_delivered' });
  // The two nobody let go take the ordinary road.
  expect(w.retyped.sort()).toEqual(['b', 'd']);
});

test('the runner is asked before a proof that cannot tell yet: a message it let go unsent is not held for that proof', async () => {
  const w = world(async () => ({
    claimed: new Set(),
    delivered: new Map([
      ['a', null],
      ['b', null],
    ]),
  }));
  w.rows.set('a', row('a'));
  w.rows.set('b', row('b'));
  w.rows.set('tail', row('tail', { owner: 'tail' }));
  Object.assign(w.ports.terminal, { neverSent: async (_id: string, sendId: string) => sendId === 'a' });
  await w.tracker.check(id);
  expect(w.rows.get('a')).toMatchObject({ fate: 'timed_out', unaccountedReason: 'not_delivered' });
  expect(w.rows.get('b')?.fate).toBe('accepted');
  expect(w.retyped).toEqual([]);
});

test('the same words sent again after a "not sent": the record is the new send\'s, and the old one stays not sent', async () => {
  const w = world();
  w.rows.set('old', row('old', { fate: 'timed_out', unaccountedReason: 'not_delivered', fateAt: at(1) }));
  w.rows.set('new', row('new', { acceptedAt: at(2), attemptAt: at(2) }));
  w.reading({ readable: true, inputs: [{ ...input, observedAt: at(3) }] });
  await w.tracker.check(id);
  expect(w.rows.get('new')?.fate).toBe('delivered');
  expect(w.rows.get('old')).toMatchObject({ fate: 'timed_out', unaccountedReason: 'not_delivered' });
  // The next look has nothing left to give the old one either.
  await w.tracker.check(id);
  expect(w.rows.get('old')?.fate).toBe('timed_out');
});

test('the same words typed twice, with a record each: both are delivered, whichever ended first', async () => {
  const w = world();
  w.rows.set('old', row('old', { fate: 'timed_out', unaccountedReason: 'not_delivered', fateAt: at(6_000) }));
  w.rows.set('new', row('new', { acceptedAt: at(7_000), attemptAt: at(7_000) }));
  w.now(9_000);
  w.reading({
    readable: true,
    inputs: [
      { ...input, proofKey: 'first-record', observedAt: at(1) },
      { ...input, proofKey: 'second-record', observedAt: at(8_000) },
    ],
  });
  await w.tracker.check(id);
  expect(w.rows.get('old')).toMatchObject({ fate: 'delivered', evidence: { key: 'first-record' } });
  expect(w.rows.get('new')).toMatchObject({ fate: 'delivered', evidence: { key: 'second-record' } });
});

test('a send that ended as not delivered is still found when its record can be read after all', async () => {
  const w = world();
  w.rows.set('old', row('old', { fate: 'timed_out', unaccountedReason: 'not_delivered', fateAt: at(1) }));
  w.reading({ readable: true, inputs: [input] });
  await w.tracker.check(id);
  expect(w.rows.get('old')?.fate).toBe('delivered');
});

test('one its runner never sent takes no record at all, also while the send that follows it is still held', async () => {
  const w = world();
  w.rows.set('old', row('old', { fate: 'timed_out', unaccountedReason: 'not_delivered', fateAt: at(1) }));
  w.rows.set('new', row('new', { acceptedAt: at(2), attemptAt: at(2), path: 'revive', held: true }));
  w.reading({ readable: true, inputs: [{ ...input, observedAt: at(3) }] });
  Object.assign(w.ports.terminal, { neverSent: async (_id: string, sendId: string) => sendId === 'old' });
  await w.tracker.check(id);
  expect(w.rows.get('old')?.fate).toBe('timed_out');
  // The start is over: the new one is looked for, and the record is still there for it.
  w.rows.set('new', { ...w.rows.get('new')!, held: undefined });
  await w.tracker.check(id);
  expect(w.rows.get('new')?.fate).toBe('delivered');
  expect(w.rows.get('old')?.fate).toBe('timed_out');
});

test('words that reached the agent joined with an ended send still prove both, in the order they were sent', async () => {
  const w = world();
  w.rows.set(
    'old',
    row('old', {
      fate: 'timed_out',
      unaccountedReason: 'not_delivered',
      message: 'hi',
      matchText: 'hi',
    }),
  );
  w.rows.set('new', row('new', { acceptedAt: at(2), attemptAt: at(2), message: 'hello', matchText: 'hello' }));
  w.reading({ readable: true, inputs: [{ ...input, text: 'hihello', observedAt: at(3) }] });
  await w.tracker.check(id);
  expect(w.rows.get('old')?.fate).toBe('delivered');
  expect(w.rows.get('new')?.fate).toBe('delivered');
});

test('a message with its proof is delivered, and no runner is asked about it', async () => {
  const w = world(async () => ({
    claimed: new Set(),
    delivered: new Map([['a', { evidence, aliases: ['old-proof-key'] }]]),
  }));
  w.rows.set('a', row('a'));
  const asked: string[] = [];
  Object.assign(w.ports.terminal, { neverSent: async (_id: string, sendId: string) => asked.push(sendId) > 0 });
  await w.tracker.check(id);
  expect(w.rows.get('a')?.fate).toBe('delivered');
  expect(asked).toEqual([]);
});

test('a revive whose final pane read fails remains uncertain and is never relaunched or retyped', async () => {
  const w = world();
  w.rows.set('a', row('a', { path: 'revive' }));
  w.reading({ readable: true, inputs: [] });
  w.now(100_000);
  Object.assign(w.ports.terminal, {
    observe: async () => {
      throw new Error('invented pane read failure');
    },
  });
  await w.tracker.check(id);
  expect(w.rows.get('a')).toMatchObject({ fate: 'unaccounted', unaccountedReason: 'revive_unconfirmed' });
  expect(w.retyped).toEqual([]);
});
