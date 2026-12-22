import { expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { KeyedSerialExecutor } from '../../../contract/index.ts';
import type { LedgerRecord, SendSettlement } from '../../../contract/index.ts';
import { instantFromEpochMs } from '@ferretry/std';
import { NativeSession } from '../../../daemon/lib/attempts/native-session.ts';
import { publishNativeAlias } from '../../../daemon/lib/attempts/native-aliases.ts';
import { isFinished, type SendEntry } from '../../../daemon/lib/attempts/rules.ts';
import { MemoryStore, rig, flush } from './support.ts';

test('an exact alias learned after the public proof was acknowledged is still durably published without another send', async () => {
  const upstream = rig();
  upstream.ledger.dispose();
  let changed = () => {};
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
  let published: readonly string[] = [];
  const writes: SendSettlement[] = [];
  const at = instantFromEpochMs(1000);
  let row: LedgerRecord = {
    sendId: 'invented-send',
    owner: 'tail',
    fate: 'accepted',
    path: 'channel',
    message: 'Invented words.',
    acceptedAt: at,
    acceptedTurn: 0,
  };
  const alias = async (proof: Parameters<typeof publishNativeAlias>[0]) =>
    await publishNativeAlias(proof, {
      rows: async () => [row],
      settle: async (_sendId, patch) => {
        writes.push(patch);
        row = { ...row, ...patch };
        published = row.evidenceAliases ?? [];
        return row;
      },
    });
  const session = new NativeSession({
    view: { all: () => [], subscribe: () => () => {} },
    port: {
      deliver: upstream.port.deliver.bind(upstream.port),
      onProof: upstream.port.onProof.bind(upstream.port),
      onSettled: upstream.port.onSettled.bind(upstream.port),
      up: () => true,
      onDrained: () => () => {},
    },
    store,
    clock: fixedClock(),
    serial: new KeyedSerialExecutor(),
    proofWindowMs: 1000,
    processIdentity: async () => 'invented-process',
    beforeHand: async () => true,
    project: async () => {
      published = session.aliases('invented-record');
      row = {
        ...row,
        fate: 'delivered',
        evidenceAliases: published,
        evidence: {
          key: 'invented-record',
          harness: 'invented-harness',
          kind: 'chat.user',
          proof: 'normal-user-record',
          observedAt: at,
          shapeVersion: 1,
          matchedTurn: 0,
          tier: 'exact-text',
        },
      };
      return true;
    },
    alias,
    warn: () => {},
  });
  changed = () => session.changed();
  try {
    await session.send({ sendId: 'invented-send', text: 'Invented words.', channel: 'mcp-channel' });
    upstream.port.settle(upstream.port.requests[0]!, { result: 'acked', key: 'invented-send' });
    upstream.port.proof({ key: 'invented-send', recordId: 'invented-record', via: 'transcript' });
    await flush();
    expect(await store.pendingProjections()).toEqual([]);
    expect(published).toEqual(['invented-send']);
    upstream.port.proof({ key: 'invented-reader-native-id', recordId: 'invented-record', via: 'transcript' });
    await flush();
    expect(published).toEqual(['invented-send', 'invented-reader-native-id']);
    expect(writes).toHaveLength(1);
    upstream.port.proof({ key: 'invented-reader-native-id', recordId: 'invented-record', via: 'transcript' });
    await flush();
    expect(writes).toHaveLength(1);
    expect(upstream.port.requests).toHaveLength(1);
  } finally {
    session.dispose();
  }
});
