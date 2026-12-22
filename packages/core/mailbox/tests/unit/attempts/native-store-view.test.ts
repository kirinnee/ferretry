import { expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import { nativeStoreView } from '../../../daemon/lib/attempts/native-store-view.ts';
import type { SendEntry } from '../../../daemon/lib/attempts/rules.ts';
import { MemoryStore, rig, flush } from './support.ts';

const entry: SendEntry = {
  sendId: 'invented-send',
  order: ['mcp-channel'],
  text: 'Invented words.',
  attempts: [{ n: 1, channel: 'mcp-channel', phase: 'handed', at: instantFromEpochMs(1000) }],
};
class Store extends MemoryStore {
  async pendingProjections() {
    return [...this.entries.values()].filter(entry => entry.projectionPending);
  }
  async acknowledgeProjection(expected: SendEntry) {
    if (this.entries.get(expected.sendId) !== expected) return false;
    const { projectionPending: _pending, ...entry } = expected;
    this.entries.set(entry.sendId, entry);
    return true;
  }
}

test('an ownership return removes stale transport work from native recovery without erasing the raw M7 history', async () => {
  const raw = new Store();
  await raw.put(entry);
  let owned = true;
  const view = nativeStoreView(raw, () => owned);
  expect(await view.pending()).toEqual([entry]);
  expect((await view.snapshot()).entries).toEqual([entry]);
  owned = false;
  expect(await view.pending()).toEqual([]);
  expect((await view.snapshot()).entries).toEqual([]);
  expect(await view.get(entry.sendId)).toEqual(entry);
  expect((await raw.snapshot()).entries).toEqual([entry]);
  const transport = rig({ store: view });
  await transport.ledger.recover();
  await flush();
  expect(transport.port.requests).toEqual([]);
  transport.ledger.dispose();
});

test('a completed return still pays its projection acknowledgement and all writes remain on the one underlying store', async () => {
  const raw = new Store();
  const view = nativeStoreView(raw, () => false);
  const refused: SendEntry = {
    ...entry,
    projectionPending: true,
    attempts: [{ ...entry.attempts[0]!, phase: 'refused' }],
  };
  await view.put(refused);
  expect(await view.pendingProjections()).toEqual([refused]);
  expect(await view.acknowledgeProjection(refused)).toBe(true);
  expect(await view.pendingProjections()).toEqual([]);
  await view.putGroup([entry]);
  expect(await raw.get(entry.sendId)).toEqual(entry);
  await view.updateProofs([{ key: 'invented-key', recordId: 'invented-record', via: 'transcript' }], []);
  expect((await raw.snapshot()).proofs).toHaveLength(1);
});
