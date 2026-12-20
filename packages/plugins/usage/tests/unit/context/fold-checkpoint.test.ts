import { describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { err, ok } from '@ferretry/std';
import { FoldReads } from '../../../daemon/lib/context/fold-reads.ts';
import { CANONICAL_BYTES } from '../../../daemon/lib/context/call-accounting.ts';
import { emptyFold, type FerretFold } from '../../../daemon/lib/context/fold-state.ts';
import { CATALOG, usage } from '../../support/context-fixtures.ts';

describe('a resumed fold validates its prefix checkpoint', () => {
  test('replaces both cached tokens and money after a same-file rewrite, even when the cursor was at EOF', async () => {
    // Arrange: the same file identity and length, but another generation of its contents.
    let checkpoint = 'generation-one';
    let output = 100;
    let stored: FerretFold | undefined;
    const starts: number[] = [];
    const subject = new FoldReads({
      events: async (_ferret, options) => {
        const from = options.from ?? 0;
        starts.push(from);
        if (options.checkpoint !== undefined && options.checkpoint !== checkpoint)
          return err({ code: 'log_cursor_stale', message: 'prefix changed' });
        return ok({
          v: 1,
          file: 'same-inode',
          from,
          end: 100,
          size: 100,
          checkpoint,
          spendFromOffset: 0,
          events: from === 0 ? [usage(1, { output })] : [],
        });
      },
      store: {
        read: async () => stored,
        write: async (_ferret, fold) => {
          stored = structuredClone(fold);
        },
      },
      nowMs: () => 0,
      yieldToLoop: async () => undefined,
      pageBytes: 100,
    });
    const read = () => subject.read('invented' as FerretId, CATALOG, false, { bytes: 1000, deadline: 1 });
    const before = await read();

    // Act: no file-token or size change gives the caller any other hint.
    checkpoint = 'generation-two';
    output = 10;
    const after = await read();

    // Assert: the stale prefix is replaced, never combined with the new one.
    expect(starts).toEqual([0, 100, 0]);
    expect(after.status).toBe('read');
    expect(after.fold.totals).toMatchObject({ calls: 1, out: 10 });
    expect(after.fold.totals.costMicros).toBeLessThan(before.fold.totals.costMicros);
    expect(stored?.checkpoint).toBe('generation-two');
    expect(stored?.totals).toEqual(after.fold.totals);
  });
});

for (const refusal of ['doubt', 'capacity']) {
  test(`a ${refusal} generation is discarded or paused until an explicit repair`, async () => {
    // Arrange: uncertainty and capacity failures must not turn into permanent warm-cache refusals.
    let event =
      refusal === 'doubt' ? usage(1, { at: undefined }) : usage(1, { messageId: 'x'.repeat(CANONICAL_BYTES) });
    let stored: FerretFold | undefined;
    const subject = new FoldReads({
      events: async () =>
        ok({
          v: 1,
          file: 'same-inode',
          from: 0,
          end: 100,
          size: 100,
          checkpoint: 'generation',
          ...(refusal === 'doubt' ? { ownerCreatedAt: '2026-01-01T00:00:00Z' } : { spendFromOffset: 0 }),
          events: [event],
        }),
      store: {
        read: async () => stored,
        write: async (_id, fold) => {
          stored = structuredClone(fold);
        },
      },
      nowMs: () => 0,
      yieldToLoop: async () => undefined,
      pageBytes: 100,
    });
    const read = () => subject.read('invented' as FerretId, CATALOG, false, { bytes: 1_000, deadline: 1 });
    expect((await read()).status).toBe(refusal === 'doubt' ? 'unreadable' : 'partial');
    if (refusal === 'doubt') expect(stored).toBeUndefined();
    else expect(stored?.accountingOverflow).toBe(true);
    // Act / Assert: repaired bytes are read from the last valid prefix, without a fresh request.
    event = usage(1);
    expect(await subject.read('invented' as FerretId, CATALOG, true, { bytes: 1000, deadline: 1 })).toMatchObject({
      status: 'read',
      fold: { totals: { calls: 1 } },
    });
    expect(stored?.totals.calls).toBe(1);
  });
}

test('an unreadable source cannot return cached figures whose prefix was not validated', async () => {
  const cached = emptyFold();
  Object.assign(cached, { offset: 100, size: 100, file: 'invented', checkpoint: 'old-prefix' });
  Object.assign(cached.totals, { calls: 2, costMicros: 100 });
  const subject = new FoldReads({
    events: async () => err({ code: 'transcript_unreadable', message: 'invented disk refusal' }),
    store: { read: async () => cached, write: async () => undefined },
    nowMs: () => 0,
    yieldToLoop: async () => undefined,
    pageBytes: 100,
  });
  const result = await subject.read('invented' as FerretId, CATALOG, false, { bytes: 100, deadline: 1 });
  expect(result.status).toBe('unreadable');
  expect(result.fold.totals).toMatchObject({ calls: 0, costMicros: 0 });
  expect(result.note).toContain('could not be read');
});

for (const carried of [1, 2]) {
  test(`a changed trusted boundary rebuilds ownership and reports ${carried} inherited requests`, async () => {
    const cached = emptyFold();
    Object.assign(cached, { offset: 100, size: 100, file: 'same-file', spendFromOffset: 0 });
    Object.assign(cached.totals, { calls: 20, costMicros: 99_000 });
    const starts: number[] = [];
    let stored: FerretFold | undefined;
    const subject = new FoldReads({
      events: async (_id, options) => {
        const from = options.from ?? 0;
        starts.push(from);
        return ok({
          v: 1,
          file: 'same-file',
          from,
          end: 100,
          size: 100,
          spendFromOffset: 50,
          events:
            from === 0
              ? [
                  ...Array.from({ length: carried }, (_, n) => usage(n + 1, { messageId: `copied-${n}`, offset: n })),
                  usage(3, { messageId: 'owned', offset: 60 }),
                ]
              : [],
        });
      },
      store: {
        read: async () => cached,
        write: async (_id, fold) => {
          stored = structuredClone(fold);
        },
      },
      nowMs: () => 0,
      yieldToLoop: async () => undefined,
      pageBytes: 100,
    });
    const result = await subject.read('invented' as FerretId, CATALOG, false, { bytes: 1_000, deadline: 1 });
    expect(starts).toEqual([100, 0]);
    expect(result.fold.totals.calls).toBe(1);
    expect(result.note).toContain(carried === 1 ? '1 earlier call came' : '2 earlier calls came');
    expect(stored?.totals).toEqual(result.fold.totals);
    expect(stored?.spendFromOffset).toBe(50);
  });
}
