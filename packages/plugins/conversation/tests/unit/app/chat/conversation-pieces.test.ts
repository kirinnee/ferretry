import { expect, test } from 'bun:test';
import { insertConversationPiece } from '../../../../app/chat/conversation-pieces.ts';
import type { ChatLogRow } from '../../../../app/chat/conversation-rows.ts';

const row = (seq: number): ChatLogRow => ({
  id: String(seq),
  version: { epoch: 1, seq },
  kind: 'assistant-text',
  text: `Invented ${seq}`,
});
test('a page inside a hole becomes its own piece; filling either side preserves the other hole', () => {
  const gap: ChatLogRow = { id: 'gap:old', version: { epoch: 1, seq: 9 }, kind: 'gap', reason: 'reconnect' };
  const first = insertConversationPiece([row(1), row(2), gap, row(9), row(10)], new Set([gap.id]), [row(5), row(6)]);
  expect(first.holes).toHaveLength(2);
  expect(first.rows.filter(row => row.kind !== 'gap').map(row => row.id)).toEqual(['1', '2', '5', '6', '9', '10']);
  const second = insertConversationPiece(first.rows, new Set(first.holes.map(gap => gap.row.id)), [row(3), row(4)]);
  expect(second.holes.map(gap => gap.row.id)).toEqual([first.holes[1]!.row.id]);
  const third = insertConversationPiece(second.rows, new Set(second.holes.map(gap => gap.row.id)), [row(7), row(8)]);
  expect(third.holes).toEqual([]);
  expect(third.rows.map(row => row.id)).toEqual(Array.from({ length: 10 }, (_, i) => String(i + 1)));
});
test('overlapping pages join once and raw unreadable gap records retain their position', () => {
  const unreadable: ChatLogRow = { ...row(3), kind: 'gap', reason: 'unreadable' };
  const result = insertConversationPiece([row(2), unreadable, row(4)], new Set(), [row(1), row(2)]);
  expect(result.rows.map(row => row.id)).toEqual(['1', '2', '3', '4']);
  expect(result.rows[2]).toBe(unreadable);
  expect(result.holes).toEqual([]);
});
