import { expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { KeyedSerialExecutor } from '../../../contract/index.ts';
import { NativeSession } from '../../../daemon/lib/attempts/native-session.ts';
import { MemoryStore, rig, flush, proofOf } from './support.ts';

test('foreign receipts never enter the public alias retry queue; a canonical late alias still does', async () => {
  const upstream = rig();
  upstream.ledger.dispose();
  class Store extends MemoryStore {
    async pendingProjections() {
      return [];
    }
    async acknowledgeProjection() {
      return true;
    }
  }
  const store = new Store();
  const canonical = new Set<string>();
  const aliases: string[] = [];
  const warnings: string[] = [];
  const session = new NativeSession({
    store,
    view: { all: () => [], subscribe: () => () => {} },
    clock: fixedClock(),
    port: {
      deliver: upstream.port.deliver.bind(upstream.port),
      onProof: upstream.port.onProof.bind(upstream.port),
      onSettled: upstream.port.onSettled.bind(upstream.port),
      up: () => true,
      onDrained: () => () => {},
    },
    serial: new KeyedSerialExecutor(),
    proofWindowMs: 1000,
    processIdentity: async () => 'invented-process',
    beforeHand: async () => true,
    project: async () => true,
    wantsAlias: proof => canonical.has(proof.recordId),
    alias: async proof => {
      aliases.push(proof.key);
    },
    warn: message => {
      warnings.push(message);
    },
  });
  try {
    for (let index = 0; index < 1000; index += 1) upstream.port.proof(proofOf(`invented-foreign-${index}`));
    await flush();
    expect(aliases).toEqual([]);
    expect(store.writes).toEqual([]);
    expect(store.proofWrites).toBe(0);
    canonical.add('invented-canonical');
    upstream.port.proof(proofOf('invented-late-alias', 'invented-canonical'));
    await flush();
    expect(aliases).toEqual(['invented-late-alias']);
    expect(warnings).toEqual([]);
  } finally {
    session.dispose();
  }
});
