import { describe, expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import { flush, proofOf, rig, send, WINDOW_MS } from './support.ts';

const process = { id: 'process-1', orderedTyped: true };
const show = async (
  r: ReturnType<typeof rig>,
  recordId: string,
  text: string,
  position: number,
  processId = process.id,
) => {
  await r.clock.advance(1);
  r.texts.set(recordId, text);
  r.sources.set(recordId, { processId, position, processIdentity: processId, at: instantFromEpochMs(r.clock.nowMs()) });
  r.port.proof(proofOf(`key-${recordId}`, recordId));
  await flush();
};
const ack = async (r: ReturnType<typeof rig>, id: string, text: string) => {
  await send(r, id, ['typed'], text);
  r.port.settle(r.port.requests.at(-1)!, { result: 'acked' });
  await flush();
};

describe('evidence closes typed candidates; clocks do not', () => {
  test('a uniquely proved later typed send closes older missing candidates on a verified FIFO transcript', async () => {
    const r = rig({ process, processIdentity: async () => process.id });
    await ack(r, 'a', 'yes');
    await ack(r, 'b', 'yes');
    await show(r, 'partial', 'yes', 1);
    await ack(r, 'c', 'distinct later words');
    await show(r, 'c-record', 'distinct later words', 2);
    for (const id of ['a', 'b']) {
      expect((await r.ledger.status(id))?.state).toBe('unconfirmed');
      expect(r.store.entries.get(id)?.words).toBeDefined();
      expect(r.store.entries.get(id)?.attempts.at(-1)?.sourceClosedAfter).toBe(2);
    }
    expect((await r.ledger.status('c'))?.state).toBe('proven');
    r.ledger.dispose();
    const restarted = rig({ process, processIdentity: async () => process.id }, r.store);
    await restarted.clock.advance(r.clock.nowMs() - restarted.clock.nowMs());
    await restarted.ledger.recover();
    await ack(restarted, 'd', 'yes');
    await show(restarted, 'partial', 'yes', 1); // Its original own time and arrival still precede D's hand.
    expect((await restarted.ledger.status('d'))?.state).toBe('awaiting-proof');
    await show(restarted, 'd-record', 'yes', 3);
    expect((await restarted.ledger.status('d'))?.state).toBe('proven');
  });

  for (const condition of ['unordered', 'other-process', 'channel', 'handed-before-ack'] as const) {
    test(`${condition} is not evidence that an old typed candidate cannot arrive`, async () => {
      const r = rig({ process: { ...process, orderedTyped: condition !== 'unordered' } });
      await send(r, 'a', ['typed'], 'yes');
      if (condition !== 'handed-before-ack') {
        r.port.settle(r.port.requests[0]!, { result: 'acked' });
        await flush();
      }
      await send(r, 'c', [condition === 'channel' ? 'mcp-channel' : 'typed'], 'distinct');
      if (condition === 'handed-before-ack') {
        r.port.settle(r.port.requests[0]!, { result: 'acked' });
        await flush();
      }
      r.port.settle(r.port.requests[1]!, {
        result: 'acked',
        ...(condition === 'channel' ? { key: 'key-c-record' } : {}),
      });
      await flush();
      await show(r, 'c-record', 'distinct', 2, condition === 'other-process' ? 'other-process' : process.id);
      expect(r.store.entries.get('a')?.words).toBeDefined();
      expect((await r.ledger.status('a'))?.state).toBe('awaiting-proof');
    });
  }

  test('an interrupt that merges queued words into the composer proves and closes nothing', async () => {
    const r = rig({ process });
    await ack(r, 'a', 'yes');
    await ack(r, 'b', 'continue');
    await show(r, 'merged', 'yes\ncontinue', 1);
    for (const id of ['a', 'b']) expect((await r.ledger.status(id))?.state).toBe('awaiting-proof');
  });

  test('a process drain settles fate but retains the claim until the new process proves absence', async () => {
    const first = rig({ process, processIdentity: async () => process.id });
    await ack(first, 'a', 'yes');
    await first.clock.advance(WINDOW_MS);
    await flush();
    first.ledger.dispose();
    const r = rig(
      {
        process: { id: 'process-2', orderedTyped: true },
        processIdentity: async () => 'process-2',
        idleBeforeHand: async (_identity, entries) =>
          entries.map(entry => ({ sendId: entry.sendId, at: instantFromEpochMs(r.clock.nowMs()) })),
      },
      first.store,
    );
    await r.clock.advance(first.clock.nowMs() - r.clock.nowMs());
    await r.ledger.recover();
    await r.ledger.drained(process.id);
    expect((await r.ledger.status('a'))?.state).toBe('unconfirmed');
    expect(r.store.entries.get('a')?.words).toBeDefined();
    expect(r.store.entries.get('a')?.attempts.at(-1)?.sourceDrained).toBe(true);
    await ack(r, 'b', 'yes');
    await show(r, 'b-record', 'yes', 1, 'process-2');
    expect((await r.ledger.status('b'))?.state).toBe('proven');
  });

  test('at the cohort cap words still leave, and an old source drain alone cannot reset attribution', async () => {
    const first = rig({ cohortLimit: 1, process });
    await ack(first, 'a', 'yes');
    await ack(first, 'overflow', 'different words');
    expect(first.port.requests).toHaveLength(2);
    expect((await first.ledger.status('overflow'))?.state).toBe('unconfirmed');
    expect(first.store.wordsUntrusted).not.toBeNull();
    first.ledger.dispose();
    const r = rig({ cohortLimit: 1, process }, first.store);
    await r.ledger.recover();
    await ack(r, 'also-overflow', 'continue');
    expect(r.port.requests).toHaveLength(1);
    await show(r, 'a-record', 'yes', 1);
    expect((await r.ledger.status('a'))?.state).not.toBe('proven');
    await r.ledger.drained(process.id);
    expect(r.store.wordsUntrusted).not.toBeNull();
    await ack(r, 'after-drain', 'continue');
    await show(r, 'after-record', 'continue', 3);
    expect((await r.ledger.status('after-drain'))?.state).toBe('unconfirmed');
    expect(r.port.requests).toHaveLength(2);
  });
});
