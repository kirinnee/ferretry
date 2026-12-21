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

test('a fresh request waits for the active reader, then actually recomputes from zero', async () => {
  // Arrange
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  let calls = 0;
  let stored: FerretFold | undefined;
  const froms: number[] = [];
  const subject = new FoldReads({
    events: async (_id, options) => {
      calls++;
      froms.push(options.from ?? 0);
      if (calls === 1) await gate;
      return ok({
        v: 1,
        spendFromOffset: 0,
        file: 'f',
        from: 0,
        end: 100,
        size: 100,
        events: [usage(1, { output: calls })],
      });
    },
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
  // Act
  const old = subject.read('invented' as FerretId, CATALOG, false, { bytes: 1000, deadline: 1 });
  const fresh = subject.read('invented' as FerretId, CATALOG, true, { bytes: 1000, deadline: 1 });
  release();
  // Assert
  expect((await old).fold.totals.out).toBe(1);
  expect((await fresh).fold.totals.out).toBe(2);
  expect(froms).toEqual([0, 0]);
});

test('an exhausted budget still validates a warm revision and withholds its old money on mismatch', async () => {
  // Arrange
  let stored = emptyFold();
  Object.assign(stored, { offset: 100, file: 'f', size: 100, checkpoint: 'old' });
  stored.totals.costMicros = 999;
  const froms: number[] = [];
  const subject = new FoldReads({
    events: async (_id, options) => {
      froms.push(options.from ?? 0);
      expect(options.validateOnly).toBe(true);
      if (options.checkpoint === 'old') return err({ code: 'log_cursor_stale', message: 'revision changed' });
      return ok({ v: 1, spendFromOffset: 0, file: 'f', from: 0, end: 0, size: 100, checkpoint: 'new', events: [] });
    },
    store: {
      read: async () => stored,
      write: async (_id, fold) => {
        stored = fold;
      },
      remove: () => {
        stored = emptyFold();
      },
    },
    nowMs: () => 1,
    yieldToLoop: async () => undefined,
    pageBytes: 100,
  });
  // Act
  const actual = await subject.read('invented' as FerretId, CATALOG, false, { bytes: 0, deadline: 0 });
  // Assert
  expect(froms).toEqual([100, 0]);
  expect(actual).toMatchObject({ status: 'partial', limited: true });
  expect(actual.fold.totals.costMicros).toBe(0);
});

test('a changed revision during stalled backoff immediately rebuilds instead of returning the old pause', async () => {
  // Arrange
  let ready = false;
  let stored: FerretFold | undefined;
  const subject = new FoldReads({
    events: async (_id, options) => {
      if (options.checkpoint === 'old' && ready) return err({ code: 'log_cursor_stale', message: 'revision changed' });
      const end = ready && !options.validateOnly ? 100 : 0;
      return ok({
        v: 1,
        spendFromOffset: 0,
        file: 'f',
        from: 0,
        end,
        size: 100,
        checkpoint: ready ? 'new' : 'old',
        events: end > 0 ? [usage(1)] : [],
      });
    },
    store: {
      read: async () => stored,
      write: async (_id, fold) => {
        stored = fold;
      },
      remove: () => {
        stored = undefined;
      },
    },
    nowMs: () => 0,
    yieldToLoop: async () => undefined,
    pageBytes: 100,
  });
  const read = () => subject.read('invented' as FerretId, CATALOG, false, { bytes: 1000, deadline: 1 });
  expect((await read()).stalled).toBe(true);
  // Act
  ready = true;
  const actual = await read();
  // Assert
  expect(actual).toMatchObject({ status: 'read', fold: { totals: { calls: 1 } } });
});

describe('a validation-only answer keeps the newest observed revision without moving the parsed offset', () => {
  for (const reason of ['exhausted budget', 'stalled backoff', 'capacity overflow'] as const) {
    test(`${reason}: the saved checkpoint and size become the observed ones`, async () => {
      // Arrange: a warm fold parsed to 100 of 100 bytes; the file has since grown to 150 and the probe saw it.
      const warm = emptyFold();
      Object.assign(warm, { offset: 100, size: 100, file: 'f', checkpoint: 'saved', spendFromOffset: 0 });
      warm.totals.calls = 2;
      warm.accountingOverflow = reason === 'capacity overflow';
      let stored: FerretFold | undefined = structuredClone(warm);
      let now = 0;
      const subject = new FoldReads({
        events: async (_id, options) => {
          expect(options.validateOnly).toBe(true);
          return ok({
            v: 1,
            spendFromOffset: 0,
            file: 'f',
            from: 100,
            end: 100,
            size: 150,
            checkpoint: 'observed',
            events: [],
          });
        },
        store: {
          read: async () => stored,
          write: async (_id, fold) => {
            stored = structuredClone(fold);
          },
        },
        nowMs: () => now,
        yieldToLoop: async () => undefined,
        pageBytes: 100,
      });
      const read = (bytes: number) =>
        subject.read('invented' as FerretId, CATALOG, false, { bytes, deadline: Number.MAX_SAFE_INTEGER });
      if (reason === 'stalled backoff') {
        // A first exhausted read stalls the ferret; the next one inside the minute is the backoff read.
        await read(0);
        stored = structuredClone(warm);
        now += 1;
      }
      // Act
      await read(reason === 'exhausted budget' ? 0 : 1_000);
      // Assert: the offset and totals are the parsed ones; only the observed revision moved.
      expect(stored).toMatchObject({ offset: 100, checkpoint: 'observed', size: 150, file: 'f' });
      expect(stored?.totals.calls).toBe(2);
    });
  }
});
