import { expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { ok } from '@ferretry/std';
import { FoldReads, STALLED_RETRY_MS } from '../../../daemon/lib/context/fold-reads.ts';
import { CATALOG } from '../../support/context-fixtures.ts';

test('Context demand shares the stalled backoff; Recompute can explicitly retry', async () => {
  // Arrange: no whole record can be read at this cursor.
  let now = 0;
  let calls = 0;
  const subject = new FoldReads({
    events: async () => {
      calls += 1;
      return ok({ v: 1, file: 'invented', from: 0, end: 0, size: 100, events: [] });
    },
    store: { read: async () => undefined, write: async () => undefined },
    nowMs: () => now,
    yieldToLoop: async () => undefined,
    pageBytes: 100,
  });
  const read = (fresh = false) =>
    subject.read('invented' as FerretId, CATALOG, fresh, { bytes: 100, deadline: now + 1 });

  // Act: repeated visible polling cannot spin the page reader.
  expect(await read()).toMatchObject({ status: 'partial', stalled: true, limited: false });
  await read();
  now += STALLED_RETRY_MS - 1;
  await read();

  // Assert: fresh is explicit; otherwise only later demand after backoff retries.
  expect(calls).toBe(3);
  await read(true);
  expect(calls).toBe(4);
  now += STALLED_RETRY_MS;
  await read();
  expect(calls).toBe(5);
});
