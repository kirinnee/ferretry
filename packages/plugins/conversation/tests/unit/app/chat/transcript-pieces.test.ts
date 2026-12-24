import { expect, test } from 'bun:test';
import { TranscriptPieces } from '../../../../app/chat/transcript-pieces.ts';
import { agentRuns, transcriptItems, type TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
const rows = (from: number, end: number): TranscriptEntry[] =>
  Array.from({ length: end - from }, (_, index) => ({
    id: `r${from + index}`,
    kind: 'assistant',
    text: `invented ${from + index}`,
  }));
test('settled rendering pieces survive appended and prepended messages without renaming mounted state', () => {
  const model = new TranscriptPieces();
  const entries = rows(0, 100);
  const items = transcriptItems(entries);
  const first = model.project(items, agentRuns(items));
  const suffix = rows(100, 110);
  const nextItems = transcriptItems([...entries, ...suffix]);
  const next = model.project(nextItems, agentRuns(nextItems));
  expect(next[0]).toBe(first[0]);
  expect(next[1]).toBe(first[1]);
  const oldIds = next.map(piece => piece.id);
  const prepend = transcriptItems([...rows(-50, 0), ...entries, ...suffix]);
  const before = model.project(prepend, agentRuns(prepend));
  expect(before.slice(-next.length).map(piece => piece.id)).toEqual(oldIds);
  expect(before.flatMap(piece => piece.items.map(item => item.entry.id))).toEqual(prepend.map(item => item.entry.id));
  expect(before.at(-1)).toBe(next.at(-1));
});
test('a ledger inserted inside a piece and a changed row preserve the other piece objects', () => {
  const model = new TranscriptPieces(),
    entries = rows(0, 100);
  const items = transcriptItems(entries),
    before = model.project(items, agentRuns(items));
  const changed = transcriptItems([
    ...entries.slice(0, 10),
    { id: 'ledger', kind: 'ledger' as const, text: 'invented pending' },
    ...entries.slice(10),
  ]);
  const after = model.project(changed, agentRuns(changed));
  expect(after[0]?.id).toBe(before[0]?.id);
  expect(after[1]).toBe(before[1]);
  expect(after.flatMap(piece => piece.items)).toHaveLength(101);
  expect(model.project([], [])).toEqual([]);
});

test('no piece is opened twice, whatever lands, moves or is loaded above, and every row is in one piece', () => {
  // A small fixed generator: the same chats every run.
  let seed = 7;
  const pick = (below: number): number => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed % below;
  };
  for (let chat = 0; chat < 60; chat++) {
    const model = new TranscriptPieces();
    let entries = rows(1_000, 1_020 + pick(20));
    let next = 2_000;
    let oldest = 1_000;
    for (let step = 0; step < 12; step++) {
      const at = pick(entries.length);
      const kind = pick(4);
      if (kind === 0) entries = [...rows(oldest - 40, oldest), ...entries];
      if (kind === 0) oldest -= 40;
      if (kind === 1) entries = [...entries.slice(0, at), ...rows(next, next + 1 + pick(40)), ...entries.slice(at)];
      if (kind === 2) entries = [...entries.slice(0, at), ...entries.slice(at + 1), entries[at] as TranscriptEntry];
      if (kind === 3) entries = [...entries, ...rows(next, next + 1 + pick(3))];
      next += 100;
      const items = transcriptItems(entries);
      const pieces = model.project(items, agentRuns(items));
      expect(new Set(pieces.map(piece => piece.id)).size).toBe(pieces.length);
      expect(pieces.flatMap(piece => piece.items.map(item => item.entry.id))).toEqual(entries.map(entry => entry.id));
    }
  }
});
