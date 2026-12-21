import { expect, test } from 'bun:test';
import type { FerretTailView, TailEvent, TailRecord, SendProof } from '@ferretry/core-ferrets/contract';
import { fixedClock } from '@ferretry/kernel/testing';
import { KeyedSerialExecutor } from '../../../contract/index.ts';
import { NativeSession } from '../../../daemon/lib/attempts/native-session.ts';
import { isFinished, type SendEntry } from '../../../daemon/lib/attempts/rules.ts';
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
function world(store = new Store()) {
  const upstream = rig();
  upstream.ledger.dispose();
  const clock = fixedClock();
  const rows: TailRecord[] = [];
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
  const create = () =>
    new NativeSession({
      view,
      port: {
        ...upstream.port,
        deliver: upstream.port.deliver.bind(upstream.port),
        onProof: upstream.port.onProof.bind(upstream.port),
        onSettled: upstream.port.onSettled.bind(upstream.port),
        up: () => linked,
        onDrained: () => () => {},
      },
      store,
      clock,
      serial: new KeyedSerialExecutor(),
      proofWindowMs: 1000,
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
      rows.push(record);
      for (const listener of listeners) listener({ type: 'record', record });
    },
  };
}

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
