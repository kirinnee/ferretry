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

test('validation-only polls keep the ORIGINAL retry deadline, so a completed record is parsed at it', async () => {
  // Arrange: the first read hits an incomplete trailing record, then an append completes it.
  let now = 0;
  let complete = false;
  const parsedAt: number[] = [];
  const subject = new FoldReads({
    events: async (_ferret, options) => {
      if (options.validateOnly === true) return ok({ v: 1, file: 'invented', from: 0, end: 0, size: 100, events: [] });
      parsedAt.push(now);
      return complete
        ? ok({ v: 1, file: 'invented', from: 0, end: 100, size: 100, events: [] })
        : ok({ v: 1, file: 'invented', from: 0, end: 0, size: 100, events: [] });
    },
    store: { read: async () => undefined, write: async () => undefined },
    nowMs: () => now,
    yieldToLoop: async () => undefined,
    pageBytes: 100,
  });
  const read = () => subject.read('invented' as FerretId, CATALOG, false, { bytes: 100, deadline: now + 1 });
  expect(await read()).toMatchObject({ status: 'partial', stalled: true });
  complete = true;

  // Act: the open Context tab polls every five seconds through the whole pause.
  const answers = [];
  for (now = 5_000; now < STALLED_RETRY_MS; now += 5_000) answers.push(await read());

  // Assert: the pause never moved, so nothing parsed early and every answer is still the pause.
  expect(parsedAt).toEqual([0]);
  expect(answers.every(answer => answer.stalled === true)).toBe(true);
  now = STALLED_RETRY_MS;
  expect(await read()).toMatchObject({ status: 'read' });
  expect(parsedAt).toEqual([0, STALLED_RETRY_MS]);
});

for (const finishesAt of [STALLED_RETRY_MS, STALLED_RETRY_MS + 1]) {
  test(`a validation read that starts inside the pause and finishes at ${String(finishesAt)} grants no new minute`, async () => {
    // Arrange: the first read pauses at 0; the next poll STARTS at 59 999 and is slow enough to finish after the deadline.
    let now = 0;
    let slow = false;
    const parsedAt: number[] = [];
    const subject = new FoldReads({
      events: async (_ferret, options) => {
        if (options.validateOnly === true) {
          if (slow) now = finishesAt;
          return ok({ v: 1, file: 'invented', from: 0, end: 0, size: 100, events: [] });
        }
        parsedAt.push(now);
        return ok({ v: 1, file: 'invented', from: 0, end: 0, size: 100, events: [] });
      },
      store: { read: async () => undefined, write: async () => undefined },
      nowMs: () => now,
      yieldToLoop: async () => undefined,
      pageBytes: 100,
    });
    const read = () => subject.read('invented' as FerretId, CATALOG, false, { bytes: 100, deadline: now + 1 });
    expect(await read()).toMatchObject({ status: 'partial', stalled: true });
    now = STALLED_RETRY_MS - 1;
    slow = true;
    expect(await read()).toMatchObject({ stalled: true });
    slow = false;

    // Act: the very next demand, after the ORIGINAL deadline.
    await read();

    // Assert: it parsed at once; the slow validation did not move the deadline to its own finish time.
    expect(parsedAt).toEqual([0, finishesAt]);
  });
}
