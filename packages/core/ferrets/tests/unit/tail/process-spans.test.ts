/**
 * Which harness process wrote a row: spans of the log's own versions, confirmed by the SAME process identity read before the first
 * fence and after the last. These tests drive the pure rule with scripted identities and fences; the false claim they guard is
 * attributing a row to the process that is merely current when it is asked about.
 */
import { expect, test } from 'bun:test';
import { createProcessSpans, MAX_SPANS } from '../../../tail/lib/process-spans.ts';

type Head = { epoch: number; seq: number } | null;
const SRC = 'aaaaaaaaaaaaaaaa';
const OTHER_SRC = 'bbbbbbbbbbbbbbbb';
/** A fence on a named source and attachment (`source: null`: the host could not prove which file it read); a bare head is source SRC on attachment A1. */
type Scripted = { at: Head; source?: string | null; attachment?: string; generation?: number };

/** A scripted world: `ids` is what `identify` answers in order (the last one repeats), `heads` what each fence answers. */
function world(ids: (string | undefined)[], heads: (Head | Scripted | 'refused')[]) {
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
      const next = heads[Math.min(head++, heads.length - 1)] as Head | Scripted | 'refused';
      if (next === 'refused') return undefined;
      const scripted = next !== null && 'at' in next ? next : { at: next as Head };
      const source = scripted.source === undefined ? SRC : (scripted.source ?? undefined);
      return {
        head: scripted.at,
        attachment: scripted.attachment ?? 'A1',
        generation: scripted.generation ?? 0,
        ...(source === undefined ? {} : { source }),
      };
    },
  });
  return { spans, calls };
}
const row = (seq: number, epoch = 1, source: 'transcript' | 'none' | 'unproved' = 'transcript', identity = SRC) => ({
  version: { epoch, seq },
  ...(source === 'none'
    ? {}
    : { source: { via: 'transcript' as const, offset: 0, length: 1, ...(source === 'unproved' ? {} : { identity }) } }),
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

test('random worlds: whatever a process wrote is attributed to that process or to nobody, never to another', async () => {
  let attributedSomewhere = 0;
  let importedHistory = 0;
  for (let seed = 1; seed <= 200; seed += 1) {
    let state = seed * 2654435761;
    const next = (n: number): number => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state % n;
    };
    // Ground truth: one writer at a time; each row is written by whoever runs, into the file being followed. A process change may
    // happen at any step; a read of the identity may fail; a fence may be refused or answer a head that is behind the truth only by
    // its own lag (never ahead). The followed file may be switched or re-attached at any step: that starts another attachment, and
    // may import the HISTORY of a transcript nobody had read (written by an earlier process, not by anything that runs here).
    let runner = 'P0';
    let generation = 0;
    let source = SRC;
    let attachment = 0;
    let sourceGeneration = 0;
    const rows: { writer: string; source: string }[] = [];
    // Time passes between the reads of ONE bracket too: rows land, the process is replaced and the file is switched at any moment.
    const tick = (): void => {
      if (next(3) === 0) rows.push({ writer: runner, source });
      if (next(7) === 0) runner = `P${++generation}`;
      // The SAME file path read again after another one (A -> B -> A) or after being written over: the generation moves and the file's
      // contents are ingested again as history, at higher versions, inside whatever span was open before it.
      if (next(11) === 0) {
        sourceGeneration += 1 + next(2);
        for (let n = 0; n <= next(3); n += 1) rows.push({ writer: `R${seed}-${rows.length}`, source });
        importedHistory += 1;
      }
      if (next(9) === 0) {
        attachment += 1;
        if (next(2) === 0) source = next(3) === 0 ? SRC : next(2) === 0 ? OTHER_SRC : 'cccccccccccccccc';
        if (next(2) === 0) {
          for (let n = 0; n <= next(3); n += 1) rows.push({ writer: `H${seed}-${rows.length}`, source });
          importedHistory += 1;
        }
      }
    };
    const spans = createProcessSpans({
      identify: async () => {
        tick();
        return next(6) === 0 ? undefined : runner;
      },
      fence: async () => {
        tick();
        return next(8) === 0
          ? undefined
          : {
              head: rows.length === 0 ? null : { epoch: 1, seq: rows.length },
              ...(next(10) === 0 ? {} : { source }),
              attachment: `A${attachment}`,
              generation: sourceGeneration,
            };
      },
    });
    for (let step = 0; step < 60; step += 1) {
      tick();
      if (next(3) === 0) await spans.observe('oak');
    }
    for (let seq = 1; seq <= rows.length; seq += 1) {
      const row_ = rows[seq - 1] as { writer: string; source: string };
      const attributed = spans.processOf('oak', row(seq, 1, 'transcript', row_.source));
      if (attributed !== undefined) expect(attributed).toBe(row_.writer);
      // Asked about under any other source, the same version is nobody's.
      expect(spans.processOf('oak', row(seq, 1, 'transcript', 'dddddddddddddddd'))).toBeUndefined();
    }
    attributedSomewhere += rows.filter(
      (r, n) => spans.processOf('oak', row(n + 1, 1, 'transcript', r.source)) !== undefined,
    ).length;
  }
  // The rule is not vacuous: across the worlds it does attribute rows, and history was imported in some of them.
  expect(attributedSomewhere).toBeGreaterThan(0);
  expect(importedHistory).toBeGreaterThan(0);
});

test('an attach between the two fences closes the span; fresh fences on the new attachment reopen it', async () => {
  const w = world(
    ['P'],
    [
      { at: { epoch: 1, seq: 2 }, attachment: 'A1' },
      { at: { epoch: 1, seq: 6 }, attachment: 'A2' }, // history of a never-read transcript was imported at (2, 6]
      { at: { epoch: 1, seq: 9 }, attachment: 'A2' },
    ],
  );
  await w.spans.observe('oak');
  await w.spans.observe('oak');
  expect([3, 4, 5, 6].map(seq => w.spans.processOf('oak', row(seq)))).toEqual([
    undefined,
    undefined,
    undefined,
    undefined,
  ]);
  await w.spans.observe('oak');
  expect([3, 6, 7, 9, 10].map(seq => w.spans.processOf('oak', row(seq)))).toEqual([
    undefined,
    undefined,
    'P',
    'P',
    undefined,
  ]);
});

test('a change of source between the two fences closes the span, whatever the attachment says', async () => {
  const w = world(
    ['P'],
    [
      { at: { epoch: 1, seq: 2 }, source: SRC },
      { at: { epoch: 1, seq: 6 }, source: OTHER_SRC },
      { at: { epoch: 1, seq: 9 }, source: OTHER_SRC },
    ],
  );
  for (let n = 0; n < 3; n += 1) await w.spans.observe('oak');
  expect([3, 5].map(seq => w.spans.processOf('oak', row(seq, 1, 'transcript', SRC)))).toEqual([undefined, undefined]);
  expect([3, 5].map(seq => w.spans.processOf('oak', row(seq, 1, 'transcript', OTHER_SRC)))).toEqual([
    undefined,
    undefined,
  ]);
  expect([7, 9].map(seq => w.spans.processOf('oak', row(seq, 1, 'transcript', OTHER_SRC)))).toEqual(['P', 'P']);
});

test("a row is only ever inside the span of its own source: another source's row in the same versions is nobody's", async () => {
  const w = world(
    ['P'],
    [
      { at: { epoch: 1, seq: 2 }, source: SRC },
      { at: { epoch: 1, seq: 9 }, source: SRC },
    ],
  );
  await w.spans.observe('oak');
  await w.spans.observe('oak');
  expect(w.spans.processOf('oak', row(5, 1, 'transcript', SRC))).toBe('P');
  expect(w.spans.processOf('oak', row(5, 1, 'transcript', OTHER_SRC))).toBeUndefined();
  expect(w.spans.processOf('oak', row(5, 1, 'unproved'))).toBeUndefined();
});

test("two sources interleaved: each has its own spans, and neither covers the other's rows", async () => {
  const w = world(
    ['P'],
    [
      { at: { epoch: 1, seq: 1 }, source: SRC, attachment: 'A1' },
      { at: { epoch: 1, seq: 4 }, source: SRC, attachment: 'A1' }, // (1,4] SRC
      { at: { epoch: 1, seq: 6 }, source: OTHER_SRC, attachment: 'A2' }, // switch: closes
      { at: { epoch: 1, seq: 9 }, source: OTHER_SRC, attachment: 'A2' }, // (6,9] OTHER
      { at: { epoch: 1, seq: 11 }, source: SRC, attachment: 'A3' }, // switch back: closes
      { at: { epoch: 1, seq: 14 }, source: SRC, attachment: 'A3' }, // (11,14] SRC
    ],
  );
  for (let n = 0; n < 6; n += 1) await w.spans.observe('oak');
  const at = (seq: number, identity: string) => w.spans.processOf('oak', row(seq, 1, 'transcript', identity));
  expect([2, 4].map(seq => at(seq, SRC))).toEqual(['P', 'P']);
  expect([2, 4].map(seq => at(seq, OTHER_SRC))).toEqual([undefined, undefined]);
  expect([7, 9].map(seq => at(seq, OTHER_SRC))).toEqual(['P', 'P']);
  expect([7, 9].map(seq => at(seq, SRC))).toEqual([undefined, undefined]);
  expect([5, 6, 10, 11].map(seq => at(seq, SRC))).toEqual([undefined, undefined, undefined, undefined]);
  expect([12, 14].map(seq => at(seq, SRC))).toEqual(['P', 'P']);
});

test('a fence with no proved source starts and ends nothing', async () => {
  const w = world(
    ['P'],
    [{ at: { epoch: 1, seq: 2 } }, { at: { epoch: 1, seq: 6 }, source: null }, { at: { epoch: 1, seq: 9 } }],
  );
  for (let n = 0; n < 3; n += 1) await w.spans.observe('oak');
  expect([3, 5, 7, 9].map(seq => w.spans.processOf('oak', row(seq)))).toEqual([
    undefined,
    undefined,
    undefined,
    undefined,
  ]);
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

test('the same source read again after another file at one path (A -> B -> A) is another generation: no span crosses it', async () => {
  // The reviewer's repro: both P2 fences name source A and one attachment; the tap read B and then A again in between, and A's
  // contents were ingested again at higher versions. The generation told them apart.
  const w = world(
    ['P2'],
    [
      { at: { epoch: 1, seq: 1 }, source: SRC, generation: 1 },
      { at: { epoch: 1, seq: 4 }, source: SRC, generation: 3 }, // A -> B -> A: (1,4] holds a reimport
      { at: { epoch: 1, seq: 7 }, source: SRC, generation: 3 },
    ],
  );
  await w.spans.observe('oak');
  await w.spans.observe('oak');
  expect([2, 3, 4].map(seq => w.spans.processOf('oak', row(seq)))).toEqual([undefined, undefined, undefined]);
  await w.spans.observe('oak');
  expect([4, 5, 7, 8].map(seq => w.spans.processOf('oak', row(seq)))).toEqual([undefined, 'P2', 'P2', undefined]);
});

test('a file written over in place is another generation too, and adjacent spans of different generations are not merged', async () => {
  const w = world(
    ['P'],
    [
      { at: { epoch: 1, seq: 1 }, generation: 5 },
      { at: { epoch: 1, seq: 3 }, generation: 5 }, // (1,3] P
      { at: { epoch: 1, seq: 6 }, generation: 6 }, // rebuilt: closes, opens
      { at: { epoch: 1, seq: 9 }, generation: 6 }, // (6,9] P
    ],
  );
  for (let n = 0; n < 4; n += 1) await w.spans.observe('oak');
  expect([2, 3, 4, 6, 7, 9].map(seq => w.spans.processOf('oak', row(seq)))).toEqual([
    'P',
    'P',
    undefined,
    undefined,
    'P',
    'P',
  ]);
});

test('a read that throws proves nothing: it is a step that ends with nothing claimed', async () => {
  const spans = createProcessSpans({
    identify: async () => {
      throw new Error('the process table is unreadable');
    },
    fence: async () => ({ head: { epoch: 1, seq: 3 }, attachment: 'A1', generation: 0, source: SRC }),
  });
  expect(await spans.observe('oak')).toBe(false);
  expect(spans.processOf('oak', row(3))).toBeUndefined();
});

test('an empty log stays open across fences on the same file and process, and the first rows are then the first span', async () => {
  const w = world(['P'], [null, null, { epoch: 1, seq: 6 }]);
  expect(await w.spans.observe('oak')).toBe(true);
  expect(await w.spans.observe('oak')).toBe(true);
  expect(await w.spans.observe('oak')).toBe(true);
  expect([1, 6, 7].map(seq => w.spans.processOf('oak', row(seq)))).toEqual(['P', 'P', undefined]);
});

test('an empty log is reopened, not carried on, when the next fence is on another attachment or generation: nothing crosses it', async () => {
  for (const next of [{ attachment: 'A2' }, { generation: 1 }]) {
    const w = world(['P'], [null, { at: null, ...next }, { at: { epoch: 1, seq: 5 }, ...next }]);
    await w.spans.observe('oak');
    await w.spans.observe('oak');
    await w.spans.observe('oak');
    // The third fence closes the span the second one opened (rows 1 to 5), and nothing reaches past it.
    expect(w.spans.processOf('oak', row(5))).toBe('P');
    expect(w.spans.processOf('oak', row(6))).toBeUndefined();
  }
});
