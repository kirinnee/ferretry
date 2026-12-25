import { describe, expect, test } from 'bun:test';
import type { FerretId } from '../../../../contract/index.ts';
import { TYPED_TEXT_TTL_MS, TYPED_TEXTS_KEPT, TypedTexts } from '../../../../daemon/lib/ferrets/typed-texts.ts';

/** What Ferretry typed lately into each pane: memory only, a few texts, ten minutes. */

const A = 'a1' as FerretId;
const B = 'b2' as FerretId;

describe('what Ferretry typed lately into a ferret’s pane', () => {
  test('keeps the newest few per ferret, oldest first, and nothing for a ferret it never typed to', () => {
    const typed = new TypedTexts(() => 1_000);
    for (const text of ['one', 'two', 'three', 'four', 'five']) typed.remember(A, text);
    typed.remember(B, 'other');
    expect(TYPED_TEXTS_KEPT).toBe(4);
    expect(typed.recent(A).map(entry => entry.text)).toEqual(['two', 'three', 'four', 'five']);
    expect(typed.recent(A).every(entry => entry.atMs === 1_000)).toBe(true);
    expect(typed.recent(B)).toEqual([{ text: 'other', atMs: 1_000 }]);
    expect(typed.recent('c3' as FerretId)).toEqual([]);
  });

  test('a text older than ten minutes says nothing, and an empty one is never kept', () => {
    let now = 0;
    const typed = new TypedTexts(() => now);
    typed.remember(A, 'early');
    now = TYPED_TEXT_TTL_MS;
    typed.remember(A, 'later');
    typed.remember(A, '   ');
    expect(typed.recent(A)).toEqual([
      { text: 'early', atMs: 0 },
      { text: 'later', atMs: TYPED_TEXT_TTL_MS },
    ]);
    now = TYPED_TEXT_TTL_MS + 1;
    expect(typed.recent(A)).toEqual([{ text: 'later', atMs: TYPED_TEXT_TTL_MS }]);
    now = 2 * TYPED_TEXT_TTL_MS + 1;
    expect(typed.recent(A)).toEqual([]);
  });

  test('forgetting a ferret drops its texts and leaves the others', () => {
    const typed = new TypedTexts(() => 0);
    typed.remember(A, 'one');
    typed.remember(B, 'two');
    typed.forget(A);
    expect(typed.recent(A)).toEqual([]);
    expect(typed.recent(B)).toEqual([{ text: 'two', atMs: 0 }]);
  });
});
