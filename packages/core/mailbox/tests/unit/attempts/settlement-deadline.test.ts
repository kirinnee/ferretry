import { expect, test } from 'bun:test';
import type { SendEntry } from '../../../daemon/lib/attempts/rules.ts';
import { flush, MemoryStore, rig, send } from './support.ts';

const EIGHT_HOURS = 8 * 60 * 60 * 1000;
const phaseOf = (store: MemoryStore, sendId: string) => store.entries.get(sendId)?.attempts.at(-1)?.phase;

/** An append can commit before its following compaction fails. */
class FailOnceAfterUnknown extends MemoryStore {
  failed = false;
  override async put(entry: SendEntry): Promise<void> {
    await super.put(entry);
    if (!this.failed && entry.attempts.at(-1)?.phase === 'unknown') {
      this.failed = true;
      throw new Error('invented compaction failure after the unknown append');
    }
  }
}

test('deadline recovery retries a committed unknown append after its compaction fails', async () => {
  const store = new FailOnceAfterUnknown();
  const r = rig({}, store);
  try {
    await send(r, 'invented-send', ['typed']);
    await r.clock.advance(61_000);
    await flush();
    expect(store.failed).toBe(true);
    expect(phaseOf(store, 'invented-send')).toBe('unknown');
    for (let i = 0; i < 20; i += 1) {
      await r.clock.advance(60_000);
      await flush();
    }
    await r.clock.advance(EIGHT_HOURS);
    await flush();
    expect(phaseOf(store, 'invented-send')).toBe('unconfirmed');
    expect(r.port.requests).toHaveLength(1);
  } finally {
    r.ledger.dispose();
  }
});

test('link-cycle recovery retries a committed unknown append before the settlement deadline', async () => {
  const store = new FailOnceAfterUnknown();
  const r = rig({}, store);
  try {
    await send(r, 'invented-send', ['typed']);
    r.open = false;
    await r.ledger.release();
    r.open = true;
    await expect(r.ledger.release()).rejects.toThrow('invented compaction failure');
    expect(store.failed).toBe(true);
    expect(phaseOf(store, 'invented-send')).toBe('unknown');
    await r.ledger.release();
    expect(phaseOf(store, 'invented-send')).toBe('unconfirmed');
    expect(r.port.requests).toHaveLength(1);
  } finally {
    r.ledger.dispose();
  }
});

test('a handed send whose settlement is lost is recovered at its deadline, never retried blind', async () => {
  const r = rig();
  await send(r, 'invented-send', ['typed']);
  expect(r.port.requests).toHaveLength(1);
  expect(phaseOf(r.store, 'invented-send')).toBe('handed');
  await r.clock.advance(EIGHT_HOURS);
  await flush();
  expect(phaseOf(r.store, 'invented-send')).toBe('unconfirmed');
  expect(r.port.requests).toHaveLength(1);
  r.ledger.dispose();
});

test('a lost settlement with proven absence moves to the next channel, like a restart would', async () => {
  const r = rig();
  r.evidence = { kind: 'absent' };
  await send(r, 'invented-send', ['mcp-channel', 'typed']);
  await r.clock.advance(61_000);
  await flush();
  expect(r.port.requests.map(request => request.attempt.channel)).toEqual(['mcp-channel', 'typed']);
  r.ledger.dispose();
});

test('a host link that cycles with the settlement lost recovers the handed send without waiting for the deadline', async () => {
  const r = rig();
  await send(r, 'invented-send', ['typed']);
  r.open = false;
  await r.ledger.release();
  expect(phaseOf(r.store, 'invented-send')).toBe('handed');
  r.open = true;
  await r.ledger.release();
  expect(phaseOf(r.store, 'invented-send')).toBe('unconfirmed');
  expect(r.port.requests).toHaveLength(1);
  r.ledger.dispose();
});

test('a link that stays up and a settlement that arrives leave the handed send alone', async () => {
  const r = rig();
  await send(r, 'invented-send', ['typed']);
  await r.ledger.release();
  await r.ledger.release();
  expect(phaseOf(r.store, 'invented-send')).toBe('handed');
  r.port.settle(r.port.requests[0]!, { result: 'acked', key: 'invented-key' });
  await flush();
  expect(phaseOf(r.store, 'invented-send')).toBe('acked');
  r.ledger.dispose();
});

test('a handed attempt found on disk by a ledger that never recovered gets its deadline from its handed time', async () => {
  const first = rig();
  await send(first, 'invented-send', ['typed']);
  first.ledger.dispose();
  const second = rig({}, first.store);
  await second.clock.advance(EIGHT_HOURS);
  await second.ledger.release();
  await flush();
  expect(phaseOf(second.store, 'invented-send')).toBe('unconfirmed');
  expect(second.port.requests).toHaveLength(0);
  second.ledger.dispose();
});

test('a write that fails after the handed append committed is recovered by the next tick', async () => {
  class FailAfterHanded extends MemoryStore {
    failing = true;
    override async put(entry: SendEntry): Promise<void> {
      await super.put(entry);
      if (this.failing && entry.attempts.at(-1)?.phase === 'handed') throw new Error('invented compaction failure');
    }
  }
  const store = new FailAfterHanded();
  const r = rig({}, store);
  await expect(send(r, 'invented-send', ['typed'])).rejects.toThrow('invented compaction failure');
  expect(r.port.requests).toHaveLength(0);
  expect(phaseOf(store, 'invented-send')).toBe('handed');
  store.failing = false;
  await r.clock.advance(1);
  await flush();
  expect(phaseOf(store, 'invented-send')).toBe('unconfirmed');
  r.ledger.dispose();
});
