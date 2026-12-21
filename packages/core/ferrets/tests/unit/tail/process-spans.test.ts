/**
 * Which harness process wrote a row: spans of the log's own versions, confirmed by the SAME process identity read before the first
 * fence and after the last. These tests drive the pure rule with scripted identities and fences; the false claim they guard is
 * attributing a row to the process that is merely current when it is asked about.
 */
import { expect, test } from 'bun:test';
import { createProcessSpans, MAX_SPANS } from '../../../tail/lib/process-spans.ts';

type Head = { epoch: number; seq: number } | null;

/** A scripted world: `ids` is what `identify` answers in order (the last one repeats), `heads` what each fence answers. */
function world(ids: (string | undefined)[], heads: (Head | 'refused')[]) {
  let id = 0;
  let head = 0;
  const calls: string[] = [];
  const spans = createProcessSpans({
    identify: async () => {
      calls.push('identify');
      return ids[Math.min(id++, ids.length - 1)];
    },
    fence: async () => {
      calls.push('fence');
      const next = heads[Math.min(head++, heads.length - 1)] as Head | 'refused';
      return next === 'refused' ? undefined : { head: next };
    },
  });
  return { spans, calls };
}
const row = (seq: number, epoch = 1, source: 'transcript' | 'none' = 'transcript') => ({
  version: { epoch, seq },
  ...(source === 'none' ? {} : { source: { via: source, offset: 0, length: 1 } }),
});

test('one bracket opens nothing that can be claimed; the next one confirms the rows between the two fences', async () => {
  const w = world(
    ['P'],
    [
      { epoch: 1, seq: 4 },
      { epoch: 1, seq: 9 },
    ],
  );
  expect(await w.spans.observe('oak')).toBe(true);
  expect([1, 4, 5, 9].map(seq => w.spans.processOf('oak', row(seq)))).toEqual([
    undefined,
    undefined,
    undefined,
    undefined,
  ]);
  expect(await w.spans.observe('oak')).toBe(true);
  // (4, 9]: the row AT the first fence belongs to before it, the row AT the second to the span.
  expect([1, 4, 5, 9, 10].map(seq => w.spans.processOf('oak', row(seq)))).toEqual([
    undefined,
    undefined,
    'P',
    'P',
    undefined,
  ]);
});

test("a row written by P1 but read after P2 started is never P2's (and is P1's only when P1 bracketed it)", async () => {
  // P1: fence 4, fence 9 (confirmed). Then P2 replaces P1: the next bracket reads P1, fence 12, then P2: nothing is confirmed.
  const w = world(
    ['P1', 'P1', 'P1', 'P1', 'P1', 'P2', 'P2', 'P2', 'P2', 'P2'],
    [
      { epoch: 1, seq: 4 },
      { epoch: 1, seq: 9 },
      { epoch: 1, seq: 12 },
      { epoch: 1, seq: 15 },
      { epoch: 1, seq: 20 },
    ],
  );
  await w.spans.observe('oak'); // P1 fence 4
  await w.spans.observe('oak'); // P1 fence 9 -> (4,9] = P1
  await w.spans.observe('oak'); // P1 fence 12, id after = P2: (9,12] NOT confirmed
  const row11 = w.spans.processOf('oak', row(11));
  await w.spans.observe('oak'); // P2 opens at 15
  await w.spans.observe('oak'); // P2 confirms (15,20]
  const seen = [3, 6, 11, 14, 17, 21].map(seq => w.spans.processOf('oak', row(seq)));
  expect(row11).toBeUndefined();
  expect(seen).toEqual([undefined, 'P1', undefined, undefined, 'P2', undefined]);
});

test('an identity that cannot be read on either side proves nothing, and drops what was open', async () => {
  for (const ids of [[undefined], ['P', 'P', undefined, 'P', 'P', 'P'], ['P', 'P', 'P', undefined]] as const) {
    const w = world(
      [...ids],
      [
        { epoch: 1, seq: 2 },
        { epoch: 1, seq: 5 },
        { epoch: 1, seq: 7 },
      ],
    );
    await w.spans.observe('oak');
    await w.spans.observe('oak');
    expect([1, 3, 4, 6].map(seq => w.spans.processOf('oak', row(seq)))).not.toContain('P');
  }
});

test('a refused fence keeps what is open when the process is unchanged, and drops it when it is not', async () => {
  const kept = world(['P'], [{ epoch: 1, seq: 2 }, 'refused', { epoch: 1, seq: 8 }]);
  await kept.spans.observe('oak');
  expect(await kept.spans.observe('oak')).toBe(false);
  await kept.spans.observe('oak');
  expect(kept.spans.processOf('oak', row(5))).toBe('P');
  const dropped = world(
    ['P', 'P', 'P', 'Q', 'Q', 'Q'],
    [{ epoch: 1, seq: 2 }, 'refused', { epoch: 1, seq: 8 }, { epoch: 1, seq: 11 }],
  );
  await dropped.spans.observe('oak');
  await dropped.spans.observe('oak'); // P read before the refused fence, then Q after: the open P is no longer provable
  await dropped.spans.observe('oak');
  await dropped.spans.observe('oak');
  expect([3, 5, 7, 9].map(seq => dropped.spans.processOf('oak', row(seq)))).not.toContain('P');
});

test('a new epoch (the log was rebuilt) clears every span of that ferret', async () => {
  const w = world(
    ['P'],
    [
      { epoch: 1, seq: 2 },
      { epoch: 1, seq: 6 },
      { epoch: 2, seq: 3 },
      { epoch: 2, seq: 8 },
    ],
  );
  await w.spans.observe('oak');
  await w.spans.observe('oak');
  expect(w.spans.processOf('oak', row(4))).toBe('P');
  await w.spans.observe('oak');
  expect(w.spans.processOf('oak', row(4))).toBeUndefined();
  await w.spans.observe('oak');
  expect(w.spans.processOf('oak', row(5, 2))).toBe('P');
  expect(w.spans.processOf('oak', row(5, 1))).toBeUndefined();
});

test("an empty log: a null head opens at the very start and the first rows are the first span's", async () => {
  const w = world(['P'], [null, { epoch: 1, seq: 3 }]);
  await w.spans.observe('oak');
  await w.spans.observe('oak');
  expect([1, 3, 4].map(seq => w.spans.processOf('oak', row(seq)))).toEqual(['P', 'P', undefined]);
});

test('only a row read from a transcript file can be attributed: a pane look or a protocol echo says nothing about a writer', async () => {
  const w = world(
    ['P'],
    [
      { epoch: 1, seq: 1 },
      { epoch: 1, seq: 9 },
    ],
  );
  await w.spans.observe('oak');
  await w.spans.observe('oak');
  expect(w.spans.processOf('oak', row(5, 1, 'none'))).toBeUndefined();
  expect(w.spans.processOf('oak', row(5))).toBe('P');
});

test('adjacent spans of the same process are one; the oldest are dropped past the cap, never the newest', async () => {
  const heads = Array.from({ length: MAX_SPANS + 6 }, (_, n) => ({ epoch: 1, seq: (n + 1) * 10 }));
  const w = world(['P'], heads);
  for (let n = 0; n < heads.length; n += 1) await w.spans.observe('oak');
  expect(w.spans.processOf('oak', row(15))).toBe('P'); // one merged span: nothing was dropped
  // Owners that change every 4 brackets cannot merge: one span each, so the cap bites.
  const steps = (MAX_SPANS + 6) * 4;
  const many = Array.from({ length: steps }, (_, n) => ({ epoch: 1, seq: (n + 1) * 10 }));
  const ids = Array.from({ length: steps * 2 }, (_, n) => `P${Math.floor(n / 8)}`);
  const alt = world(ids, many);
  for (let n = 0; n < steps; n += 1) await alt.spans.observe('oak');
  expect(alt.spans.processOf('oak', row(steps * 10 - 5))).toBeDefined();
  expect(alt.spans.processOf('oak', row(15))).toBeUndefined();
});

test('callers arriving while a bracket runs share ONE more bracket that starts after they asked', async () => {
  const w = world(['P'], [{ epoch: 1, seq: 1 }]);
  const all = await Promise.all([
    w.spans.observe('oak'),
    w.spans.observe('oak'),
    w.spans.observe('oak'),
    w.spans.observe('oak'),
  ]);
  expect(all).toEqual([true, true, true, true]);
  expect(w.calls.filter(call => call === 'fence')).toHaveLength(2);
  // Another ferret is its own lane.
  await w.spans.observe('elm');
  expect(w.calls.filter(call => call === 'fence')).toHaveLength(3);
});

test('forget drops a ferret that is gone', async () => {
  const w = world(
    ['P'],
    [
      { epoch: 1, seq: 1 },
      { epoch: 1, seq: 9 },
    ],
  );
  await w.spans.observe('oak');
  await w.spans.observe('oak');
  w.spans.forget('oak');
  expect(w.spans.processOf('oak', row(5))).toBeUndefined();
});

test('random worlds: whatever a process wrote is attributed to that process or to nobody, never to another', async () => {
  let attributedSomewhere = 0;
  for (let seed = 1; seed <= 200; seed += 1) {
    let state = seed * 2654435761;
    const next = (n: number): number => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state % n;
    };
    // Ground truth: one writer at a time; each row is written by whoever runs. A process change may happen at any step;
    // a read of the identity may fail; a fence may be refused or answer a head that is behind the truth only by its own lag (never ahead).
    let runner = 'P0';
    let generation = 0;
    const writers: string[] = [];
    // Time passes between the reads of ONE bracket too: rows land and the process is replaced at any moment.
    const tick = (): void => {
      if (next(3) === 0) writers.push(runner);
      if (next(7) === 0) runner = `P${++generation}`;
    };
    const spans = createProcessSpans({
      identify: async () => {
        tick();
        return next(6) === 0 ? undefined : runner;
      },
      fence: async () => {
        tick();
        return next(8) === 0 ? undefined : { head: writers.length === 0 ? null : { epoch: 1, seq: writers.length } };
      },
    });
    for (let step = 0; step < 60; step += 1) {
      tick();
      if (next(3) === 0) await spans.observe('oak');
    }
    for (let seq = 1; seq <= writers.length; seq += 1) {
      const attributed = spans.processOf('oak', row(seq));
      if (attributed !== undefined) expect(attributed).toBe(writers[seq - 1] as string);
    }
    attributedSomewhere += writers.filter((_, n) => spans.processOf('oak', row(n + 1)) !== undefined).length;
  }
  // The rule is not vacuous: across the worlds it does attribute rows.
  expect(attributedSomewhere).toBeGreaterThan(0);
});
