import { expect, test } from 'bun:test';
import type { FerretTailView, TailEvent, TailRecord, SendProof } from '@ferretry/core-ferrets/contract';
import { fixedClock } from '@ferretry/kernel/testing';
import { KeyedSerialExecutor } from '../../../contract/index.ts';
import { NativeSession } from '../../../daemon/lib/attempts/native-session.ts';
import { isFinished, type SendEntry } from '../../../daemon/lib/attempts/rules.ts';
import { wordKey } from '../../../daemon/lib/attempts/words.ts';
import { idleFacts } from '../../../daemon/lib/attempts/idle-probe.ts';
import { ok } from '@ferretry/std';
import { MemoryStore, rig, flush } from './support.ts';

class Store extends MemoryStore {
  changed = () => {};
  override async put(entry: SendEntry): Promise<void> {
    await super.put(isFinished(entry) ? { ...entry, projectionPending: true } : entry);
    this.changed();
  }
  pendingProjections = async () => [...this.entries.values()].filter(entry => entry.projectionPending === true);
  async acknowledgeProjection(expected: SendEntry): Promise<boolean> {
    if (this.entries.get(expected.sendId) !== expected) return false;
    const { projectionPending: _pending, ...row } = expected;
    this.entries.set(row.sendId, row);
    return true;
  }
}
function world(store = new Store(), typed = false, earlyGap = false) {
  const upstream = rig();
  upstream.ledger.dispose();
  const clock = fixedClock();
  const rows: TailRecord[] = earlyGap
    ? [{ recordId: 'gap:invented-start', kind: 'turn', version: { epoch: 1, seq: 1 } }]
    : [];
  const listeners = new Set<(event: TailEvent) => void>();
  const view: FerretTailView = {
    all: () => rows,
    subscribe: listener => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  const applied: SendEntry[] = [];
  const aliases: SendProof[] = [];
  let linked = true;
  let identity: string | undefined = 'invented-process';
  let ordered = true;
  let fifo = true;
  let payload: string | undefined;
  let empty = false;
  const drained = new Set<(file: string | undefined) => void>();
  const push = (record: TailRecord) => {
    rows.push(record);
    for (const listener of listeners) listener({ type: 'record', record });
  };
  const create = () =>
    new NativeSession({
      view,
      port: {
        ...upstream.port,
        deliver: upstream.port.deliver.bind(upstream.port),
        onProof: upstream.port.onProof.bind(upstream.port),
        onSettled: upstream.port.onSettled.bind(upstream.port),
        up: () => linked,
        onDrained: listener => {
          drained.add(listener);
          return () => {
            drained.delete(listener);
          };
        },
      },
      store,
      clock,
      serial: new KeyedSerialExecutor(),
      proofWindowMs: 1000,
      ...(typed
        ? {
            typed: {
              prepare: async (entry: SendEntry) => {
                const text = payload ?? entry.text ?? '';
                return { text, matchWords: wordKey(text) };
              },
              idleBeforeHand: async (current: string, candidates: readonly SendEntry[]) =>
                empty
                  ? await idleFacts(
                      {
                        processIdentity: async () => identity,
                        observe: async () => ok({ alive: true, dead: false, promptReady: true, activeWork: false }),
                        heldAt: async () => ok(undefined),
                      },
                      current,
                      candidates.map(entry => ({
                        sendId: entry.sendId,
                        text: entry.attempts.at(-1)?.typedText ?? entry.text,
                      })),
                      () => clock.now(),
                    )
                  : [],
              emptyIdle: async () =>
                empty && identity !== undefined
                  ? { processIdentity: identity, at: clock.now(), queueEmpty: true as const }
                  : undefined,
              orderedTyped: () => fifo,
            },
          }
        : {}),
      beforeHand: async () => ordered,
      processIdentity: async () => identity,
      project: async entry => {
        applied.push(entry);
        return true;
      },
      alias: async proof => {
        aliases.push(proof);
      },
      warn: () => {},
    });
  const session = create();
  store.changed = () => session.changed();
  return {
    upstream,
    store,
    clock,
    session,
    create,
    applied,
    aliases,
    payload: (text: string) => {
      payload = text;
    },
    fifo: (value: boolean) => {
      fifo = value;
    },
    empty: (value: boolean) => {
      empty = value;
    },
    drain: (file: string | undefined) => {
      for (const listener of drained) listener(file);
    },
    drainListeners: () => drained.size,
    user: (text: string, sourceIdentity = '0123456789abcdef'): string => {
      const recordId = `invented-user-${rows.length + 1}`;
      push({
        recordId,
        version: { epoch: 1, seq: rows.length + 1 },
        kind: 'user',
        text,
        at: clock.now(),
        source: {
          via: 'transcript',
          identity: sourceIdentity,
          offset: (rows.length + 1) * 100,
          length: Buffer.byteLength(text),
        },
      });
      return recordId;
    },
    gap: () => {
      push({
        recordId: `gap:line-too-large:invented-${rows.length}`,
        version: { epoch: 1, seq: rows.length + 1 },
        kind: 'turn',
      });
    },
    followers: () => listeners.size,
    linked: (value: boolean) => {
      linked = value;
    },
    identity: (value: string | undefined) => {
      identity = value;
    },
    ordered: (value: boolean) => {
      ordered = value;
    },
    receipt: (key: string) => {
      const record: TailRecord = {
        recordId: `record-${key}`,
        version: { epoch: 1, seq: rows.length + 1 },
        kind: 'user',
        sent: { key, via: 'transcript' },
      };
      push(record);
    },
  };
}

test('a gap present during typed graph construction is durably retained before recovery can infer absence', async () => {
  const store = new Store();
  const at = fixedClock().now();
  await store.put({
    sendId: 'invented-open',
    text: 'Invented words.',
    words: wordKey('Invented words.'),
    order: ['typed'],
    attempts: [
      {
        n: 1,
        channel: 'typed',
        phase: 'unknown',
        at,
        handedAt: at,
        handedOrder: 1,
        processIdentity: 'invented-process',
      },
    ],
  });
  const w = world(store, true, true);
  try {
    await w.session.recover();
    await flush();
    expect(store.sourceGapThrough).toBeGreaterThanOrEqual(1);
    expect(w.upstream.port.requests).toHaveLength(0);
  } finally {
    w.session.dispose();
  }
});

test('native execution composes durable prepare/hand, immutable full text, exact proof and public projection', async () => {
  const w = world();
  const text = 'Invented long prose.\n'.repeat(300);
  await w.session.send({ sendId: 'invented-one', text, channel: 'mcp-channel' });
  const request = w.upstream.port.requests[0]!;
  expect(w.followers()).toBe(1);
  expect(request.text).toBe(text);
  expect(w.store.writes.slice(0, 2).map(entry => entry.attempts.at(-1)?.phase)).toEqual(['prepared', 'handed']);
  w.receipt('invented-one');
  w.upstream.port.settle(request, { result: 'acked', key: 'invented-one' });
  await flush();
  expect(w.applied.at(-1)?.attempts.at(-1)?.phase).toBe('proven');
  expect(await w.store.pendingProjections()).toEqual([]);
  await w.session.send({ sendId: 'invented-one', text, channel: 'mcp-channel' });
  expect(w.upstream.port.requests).toHaveLength(1);
  w.session.dispose();
  expect(w.followers()).toBe(0);
});

test('closed native fates release their followed window, retain late exact aliases, and follow again before a new hand', async () => {
  const w = world();
  try {
    await w.session.send({ sendId: 'invented-one', text: 'Invented first words.', channel: 'app-server' });
    w.upstream.port.settle(w.upstream.port.requests[0]!, { result: 'acked', key: 'invented-first-key' });
    w.receipt('invented-first-key');
    await flush();
    expect(await w.store.pendingProjections()).toEqual([]);
    expect(w.followers()).toBe(0);
    const late = { key: 'invented-late-alias', recordId: 'record-invented-first-key', via: 'transcript' as const };
    w.upstream.port.proof(late);
    await flush();
    expect(w.aliases).toContainEqual(late);
    await w.session.send({ sendId: 'invented-two', text: 'Invented second words.', channel: 'app-server' });
    expect(w.followers()).toBe(1);
    expect(w.upstream.port.requests).toHaveLength(2);
  } finally {
    w.session.dispose();
  }
});

test('host loss, an older Mailbox row, or unreadable process identity keep a send prepared without bytes', async () => {
  for (const fence of ['link', 'order', 'identity'] as const) {
    const w = world();
    if (fence === 'link') w.linked(false);
    else if (fence === 'order') w.ordered(false);
    else w.identity(undefined);
    await w.session.send({ sendId: 'invented-one', text: 'Invented words.', channel: 'app-server' });
    expect(w.upstream.port.requests).toEqual([]);
    expect((await w.store.get('invented-one'))?.attempts.at(-1)?.phase).toBe('prepared');
    w.linked(true);
    w.ordered(true);
    w.identity('invented-process');
    await w.session.release();
    expect(w.upstream.port.requests).toHaveLength(1);
    w.session.dispose();
  }
});

test('a daemon restart after an unanswered hand never runs it again and exact stored evidence can repair its fate', async () => {
  const w = world();
  await w.session.send({ sendId: 'invented-one', text: 'Invented words.', channel: 'mcp-channel' });
  w.session.dispose();
  w.receipt('invented-one');
  const restarted = w.create();
  w.store.changed = () => restarted.changed();
  await restarted.recover();
  await flush();
  expect((await w.store.get('invented-one'))?.attempts.at(-1)?.phase).toBe('proven');
  expect(w.upstream.port.requests).toHaveLength(1);
  expect(w.applied.at(-1)?.attempts.at(-1)?.phase).toBe('proven');
  restarted.dispose();
});

test('a restart without a stored key stays honestly unconfirmed and never resends the native prose', async () => {
  const w = world();
  await w.session.send({ sendId: 'invented-one', text: 'Invented words.', channel: 'app-server' });
  w.session.dispose();
  const restarted = w.create();
  w.store.changed = () => restarted.changed();
  await restarted.recover();
  await flush();
  expect((await w.store.get('invented-one'))?.attempts.at(-1)?.phase).toBe('unconfirmed');
  expect(w.upstream.port.requests).toHaveLength(1);
  restarted.dispose();
});

test('typed composition saves the real pointer before its hand and consumes only a complete sourced USER receipt', async () => {
  const w = world(new Store(), true);
  const text = 'Read the invented file /invented/turns/turn-001.md.';
  w.payload(text);
  try {
    await w.session.send({ sendId: 'invented-typed', text: 'Invented complete original prose.', channel: 'typed' });
    const request = w.upstream.port.requests[0]!;
    expect(request.text).toBe(text);
    expect((await w.store.get('invented-typed'))?.attempts[0]).toMatchObject({
      typedText: text,
      typedWords: wordKey(text),
    });
    w.upstream.port.settle(request, { result: 'acked' });
    const recordId = w.user(text);
    await flush();
    expect((await w.store.get('invented-typed'))?.attempts[0]).toMatchObject({ phase: 'proven', recordId });
    expect(w.session.aliases(recordId)).toEqual([]);
    expect(w.upstream.port.requests).toHaveLength(1);
  } finally {
    w.session.dispose();
  }
  expect(w.followers()).toBe(0);
  expect(w.drainListeners()).toBe(0);
});

test('two equal typed sends are withheld after one USER row and proved together after two distinct canonical rows', async () => {
  const w = world(new Store(), true);
  try {
    for (const sendId of ['invented-a', 'invented-b']) {
      await w.session.send({ sendId, text: 'Invented equal words.', channel: 'typed' });
      w.upstream.port.settle(w.upstream.port.requests.at(-1)!, { result: 'acked' });
      await flush();
    }
    w.user('Invented equal words.');
    await flush();
    for (const sendId of ['invented-a', 'invented-b'])
      expect((await w.store.get(sendId))?.attempts[0]?.phase).toBe('acked');
    w.user('Invented equal words.');
    await flush();
    const records = new Set<string>();
    for (const sendId of ['invented-a', 'invented-b']) {
      const last = (await w.store.get(sendId))?.attempts[0];
      expect(last?.phase).toBe('proven');
      records.add(last!.recordId!);
    }
    expect(records.size).toBe(2);
    expect(w.upstream.port.requests).toHaveLength(2);
  } finally {
    w.session.dispose();
  }
});

test('a mixed native candidate reserves equal words but only its exact key permits the other record to prove typed input', async () => {
  const w = world(new Store(), true);
  try {
    const text = 'Invented equal mixed words.';
    await w.session.send({ sendId: 'invented-native', text, channel: 'app-server' });
    const native = w.upstream.port.requests[0]!;
    w.upstream.port.settle(native, { result: 'unknown', reason: 'invented interrupted native reply' });
    await flush();
    await w.session.send({ sendId: 'invented-typed', text, channel: 'typed' });
    w.upstream.port.settle(w.upstream.port.requests[1]!, { result: 'acked' });
    await flush();
    const first = w.user(text);
    const second = w.user(text);
    await flush();
    expect((await w.store.get('invented-native'))?.attempts[0]?.phase).toBe('unconfirmed');
    expect((await w.store.get('invented-typed'))?.attempts[0]?.phase).toBe('acked');
    w.upstream.port.settle(native, { result: 'acked', key: 'invented-native-key' });
    w.upstream.port.proof({ key: 'invented-native-key', recordId: first, via: 'transcript' });
    await flush();
    expect((await w.store.get('invented-native'))?.attempts[0]).toMatchObject({ phase: 'proven', recordId: first });
    expect((await w.store.get('invented-typed'))?.attempts[0]).toMatchObject({ phase: 'proven', recordId: second });
    expect(w.upstream.port.requests).toHaveLength(2);
  } finally {
    w.session.dispose();
  }
});

test('a post-hand gap and file-only drain never close a typed candidate before its own later positive record', async () => {
  const w = world(new Store(), true);
  try {
    w.user('Invented earlier context.');
    await w.session.send({ sendId: 'invented-old', text: 'Invented old words.', channel: 'typed' });
    w.upstream.port.settle(w.upstream.port.requests[0]!, { result: 'acked' });
    await flush();
    w.gap();
    await w.session.send({ sendId: 'invented-new', text: 'Invented distinct words.', channel: 'typed' });
    w.upstream.port.settle(w.upstream.port.requests[1]!, { result: 'acked' });
    w.user('Invented distinct words.');
    await flush();
    w.drain('/invented/private-transcript-path');
    w.drain(undefined);
    await flush();
    expect((await w.store.get('invented-old'))?.attempts[0]?.phase).toBe('acked');
    expect((await w.store.get('invented-old'))?.attempts[0]?.sourceClosedAfter).toBeUndefined();
    w.user('Invented old words.');
    await flush();
    expect((await w.store.get('invented-old'))?.attempts[0]?.phase).toBe('proven');
    expect(w.upstream.port.requests).toHaveLength(2);
  } finally {
    w.session.dispose();
  }
});

test('overflow resets only on the positive whole-empty look of a different known process', async () => {
  const w = world(new Store(), true);
  try {
    w.store.wordsUntrusted = 1;
    w.store.wordBarrier = { processIdentity: 'invented-process', at: w.clock.now() };
    await w.session.idle();
    expect(w.store.wordsUntrusted).toBe(1);
    w.empty(true);
    await w.session.idle();
    expect(w.store.wordsUntrusted).toBe(1);
    w.identity('invented-other-process');
    await w.clock.advance(1);
    await w.session.idle();
    expect(w.store.wordsUntrusted).toBeNull();
    expect(w.upstream.port.requests).toEqual([]);
  } finally {
    w.session.dispose();
  }
  const native = world();
  await native.session.idle();
  native.session.dispose();
});

for (const finish of ['new-send', 'dispose'] as const)
  test(`an idle read cannot release a view after ${finish} changes the session`, async () => {
    const w = world();
    let unlock = () => {};
    const gate = new Promise<void>(resolve => {
      unlock = resolve;
    });
    try {
      await w.session.send({ sendId: 'invented-before-idle', text: 'Invented first words.', channel: 'app-server' });
      w.upstream.port.settle(w.upstream.port.requests[0]!, { result: 'acked', key: 'invented-idle-key' });
      w.receipt('invented-idle-key');
      await flush();
      expect(w.followers()).toBe(0);
      const pending = w.store.pending.bind(w.store);
      let held = false;
      let once = true;
      w.store.pending = async () => {
        const snapshot = await pending();
        if (once && snapshot.length === 0) {
          once = false;
          held = true;
          await gate;
        }
        return snapshot;
      };
      w.session.changed();
      await flush();
      expect(held).toBe(true);
      if (finish === 'new-send')
        await w.session.send({ sendId: 'invented-after-idle', text: 'Invented later words.', channel: 'app-server' });
      else w.session.dispose();
      unlock();
      await flush();
      expect(w.followers()).toBe(finish === 'new-send' ? 1 : 0);
    } finally {
      unlock();
      w.session.dispose();
    }
  });

test('a source-only USER after a FIFO marker leaves the later equal-word send honestly unconfirmed', async () => {
  const w = world(undefined, true);
  try {
    w.user('Invented prior history.');
    await flush();
    await w.session.send({ sendId: 'invented-lost-old', text: 'Invented continue.', channel: 'typed' });
    w.upstream.port.settle(w.upstream.port.requests[0]!, { result: 'acked' });
    await flush();
    await w.clock.advance(1001);
    await flush();
    await w.session.send({ sendId: 'invented-boundary', text: 'Invented unique boundary.', channel: 'typed' });
    w.upstream.port.settle(w.upstream.port.requests[1]!, { result: 'acked' });
    w.user('Invented unique boundary.');
    await flush();
    expect((await w.store.get('invented-lost-old'))?.attempts[0]?.sourceClosedAfter).toBeDefined();
    await w.session.send({ sendId: 'invented-new-continue', text: 'Invented continue.', channel: 'typed' });
    w.upstream.port.settle(w.upstream.port.requests[2]!, { result: 'acked' });
    w.user('Invented continue.');
    await flush();
    expect((await w.store.get('invented-new-continue'))?.attempts[0]?.phase).not.toBe('proven');
    await w.clock.advance(1001);
    await flush();
    expect((await w.store.get('invented-new-continue'))?.attempts[0]?.phase).toBe('unconfirmed');
    expect(w.upstream.port.requests).toHaveLength(3);
    expect((await w.store.get('invented-lost-old'))?.attempts[0]?.phase).toBe('unconfirmed');
  } finally {
    w.session.dispose();
  }
});

test('a real positive own-words probe cannot assign a source-only USER to its runner; the later send stays unconfirmed', async () => {
  const w = world(undefined, true);
  try {
    w.user('Invented old-process history.');
    await flush();
    await w.session.send({ sendId: 'invented-before-process', text: 'Invented continue.', channel: 'typed' });
    w.upstream.port.settle(w.upstream.port.requests[0]!, { result: 'acked' });
    await flush();
    await w.clock.advance(1001);
    await flush();
    w.identity('invented-new-process');
    w.empty(true);
    await w.session.send({ sendId: 'invented-after-process', text: 'Invented continue.', channel: 'typed' });
    expect((await w.store.get('invented-before-process'))?.attempts[0]?.idleFences).toEqual([
      { processIdentity: 'invented-new-process', at: w.clock.now() },
    ]);
    w.upstream.port.settle(w.upstream.port.requests[1]!, { result: 'acked' });
    await w.clock.advance(1);
    w.user('Invented continue.', 'fedcba9876543210');
    await flush();
    expect((await w.store.get('invented-after-process'))?.attempts[0]?.phase).not.toBe('proven');
    await w.clock.advance(1001);
    await flush();
    expect((await w.store.get('invented-after-process'))?.attempts[0]?.phase).toBe('unconfirmed');
    expect(w.upstream.port.requests).toHaveLength(2);
    expect((await w.store.get('invented-before-process'))?.attempts[0]?.phase).toBe('unconfirmed');
  } finally {
    w.session.dispose();
  }
});
