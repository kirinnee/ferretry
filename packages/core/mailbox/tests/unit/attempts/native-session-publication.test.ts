import { expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import type { TailEvent, TailRecord } from '@ferretry/core-ferrets/contract';
import { KeyedSerialExecutor } from '../../../contract/index.ts';
import { NativeSession } from '../../../daemon/lib/attempts/native-session.ts';
import { isFinished, type SendEntry } from '../../../daemon/lib/attempts/rules.ts';
import { MemoryStore, rig, flush } from './support.ts';

test('native publication failure stays durable, warns once, retries without bytes and retains exact aliases', async () => {
  const clock = fixedClock();
  const upstream = rig();
  upstream.ledger.dispose();
  let changed = () => {};
  let failing = true;
  const warnings: string[] = [];
  const listeners = new Set<(event: TailEvent) => void>();
  class Store extends MemoryStore {
    override async put(entry: SendEntry): Promise<void> {
      await super.put(isFinished(entry) ? { ...entry, projectionPending: true } : entry);
      changed();
    }
    async pendingProjections() {
      return [...this.entries.values()].filter(entry => entry.projectionPending === true);
    }
    async acknowledgeProjection(expected: SendEntry) {
      if (this.entries.get(expected.sendId) !== expected) return false;
      const { projectionPending: _pending, ...entry } = expected;
      this.entries.set(entry.sendId, entry);
      return true;
    }
  }
  const store = new Store();
  const session = new NativeSession({
    view: {
      all: () => [],
      subscribe: listener => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    port: {
      deliver: upstream.port.deliver.bind(upstream.port),
      onProof: upstream.port.onProof.bind(upstream.port),
      onSettled: upstream.port.onSettled.bind(upstream.port),
      up: () => true,
      onDrained: () => () => {},
    },
    store,
    clock,
    serial: new KeyedSerialExecutor(),
    proofWindowMs: 1000,
    processIdentity: async () => 'invented-process',
    beforeHand: async () => true,
    project: async () => {
      if (failing) throw new Error('invented public ledger failure');
      return true;
    },
    warn: note => {
      warnings.push(note);
    },
  });
  changed = () => session.changed();
  await session.send({ sendId: 'invented-send', text: 'Invented words.', channel: 'mcp-channel' });
  upstream.port.settle(upstream.port.requests[0]!, { result: 'acked', key: 'invented-send' });
  const record: TailRecord = {
    recordId: 'invented-record',
    kind: 'user',
    version: { epoch: 1, seq: 1 },
    sent: { key: 'invented-send', via: 'transcript' },
  };
  for (const listener of listeners) listener({ type: 'record', record });
  await flush();
  expect(await store.pendingProjections()).toHaveLength(1);
  expect(warnings).toHaveLength(1);
  expect(session.aliases(record.recordId)).toEqual(['invented-send']);
  failing = false;
  await clock.advance(1000);
  await flush();
  expect(await store.pendingProjections()).toEqual([]);
  expect(upstream.port.requests).toHaveLength(1);
  session.dispose();
});
