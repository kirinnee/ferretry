import { describe, expect, test } from 'bun:test';
import { browserPageId, isBrowserPageId } from '../../../daemon/pages/page-id.ts';
import { PAGE_SERIAL_BLOCK, readWorkerMemory, WorkerMemoryLedger } from '../../../daemon/worker/memory.ts';

/** The ids a worker handed this memory issues: what `main.ts` does with `serial`, however many of them it tells anybody about. */
function issued(serial: number, count: number): string[] {
  return Array.from({ length: count }, (_, at) => browserPageId('', serial + at + 1));
}

describe('what the next worker over a Chrome is told', () => {
  test('its page ids never meet one the last worker issued, the thousands of throwaway tabs it told nobody about included', () => {
    const ledger = new WorkerMemoryLedger();
    const first = issued(0, 5_000);
    // Only a page of the shared profile is ever told.
    ledger.page('T1', first[0] ?? '');
    const next = readWorkerMemory(JSON.stringify(ledger.forNext()));
    if (next === undefined) throw new Error('no memory');

    const second = issued(next.serial, 5_000);
    expect(second.filter(id => first.includes(id))).toEqual([]);
    expect(second.every(isBrowserPageId)).toBe(true);
    // A page the daemon knows by its target keeps its id; nothing else is carried over.
    expect(next.pages).toEqual({ T1: 'pg-1' });
  });

  test('each worker gets a block of its own: one that failed to start, and one started over a Chrome that had several', () => {
    const ledger = new WorkerMemoryLedger();
    const failed = ledger.forNext();
    const second = ledger.forNext();
    const third = new WorkerMemoryLedger(second).forNext();
    expect([failed, second, third].map(memory => memory.serial / PAGE_SERIAL_BLOCK)).toEqual([1, 2, 3]);
  });

  test('a page that closed is not carried over, and what cannot be read starts no worker', () => {
    const ledger = new WorkerMemoryLedger();
    ledger.page('T1', 'pg-1');
    ledger.closed('pg-1');
    expect(ledger.forNext().pages).toEqual({});
    expect(readWorkerMemory(undefined)).toBeUndefined();
    for (const text of ['', 'nonsense', '{"pages":{},"secrets":false}'])
      expect(() => readWorkerMemory(text)).toThrow('could not be read');
  });
});
