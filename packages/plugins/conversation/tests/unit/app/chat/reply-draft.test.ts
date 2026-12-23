import { describe, expect, it } from 'bun:test';
import type { SessionReplyDraft } from '@ferretry/core-ferrets/contract';
import { normalizeForCover } from '@ferretry/std';
import {
  COVER_PREFIX_CHARS,
  DRAFT_LINGER_MS,
  draftCovers,
  type DraftMemory,
  draftRowId,
  type HeldDraft,
  reduceDraft,
  withDraft,
} from '../../../../app/chat/reply-draft.ts';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';

const at = '2026-12-17T12:00:00.000Z' as SessionReplyDraft['at'];
const piece = (id: string, from: number, text: string): SessionReplyDraft => ({ sessionId: 'F1', id, at, from, text });
const end = (id: string): SessionReplyDraft => ({ sessionId: 'F1', id, at, end: true });
const user = (id: string, ms?: number): TranscriptEntry => ({
  id,
  kind: 'user',
  text: 'question',
  ...(ms === undefined ? {} : { at: ms }),
});
const assistant = (id: string, text: string): TranscriptEntry => ({ id, kind: 'assistant', text });
const tool = (id: string): TranscriptEntry => ({ id, kind: 'tool', text: 'ran a command' });
const ledger = (id: string): TranscriptEntry => ({ id, kind: 'ledger', text: 'sending' });

describe('reduceDraft', () => {
  it('starts a draft on a from-0 piece and grows it by deltas', () => {
    const first = reduceDraft(null, piece('d1', 0, 'Hello'), 1);
    expect(first).toEqual({ id: 'd1', text: 'Hello' });
    expect(reduceDraft(first, piece('d1', 5, ', world'), 2)).toEqual({ id: 'd1', text: 'Hello, world' });
  });

  it('a long draft arrives as consecutive pieces and is held whole', () => {
    const piece8k = 'a'.repeat(8_000);
    let held = reduceDraft(null, piece('d1', 0, piece8k), 1);
    held = reduceDraft(held, piece('d1', 8_000, piece8k), 2);
    held = reduceDraft(held, piece('d1', 16_000, 'tail'), 3);
    expect(held?.text.length).toBe(16_004);
  });

  it('a rewrite from a smaller offset replaces the tail', () => {
    const held: HeldDraft = { id: 'd1', text: 'Hello, world' };
    expect(reduceDraft(held, piece('d1', 3, 'p!'), 2)).toEqual({ id: 'd1', text: 'Help!' });
  });

  it('ignores a piece past what it holds (a frame was missed), and a new id that does not start at 0', () => {
    const held: HeldDraft = { id: 'd1', text: 'Hello' };
    expect(reduceDraft(held, piece('d1', 9, 'late'), 2)).toBe(held);
    expect(reduceDraft(held, piece('d2', 4, 'mid'), 2)).toBe(held);
    expect(reduceDraft(null, piece('d2', 4, 'mid'), 2)).toBeNull();
  });

  it('a new id from 0 replaces the draft', () => {
    expect(reduceDraft({ id: 'd1', text: 'old' }, piece('d2', 0, 'new'), 2)).toEqual({ id: 'd2', text: 'new' });
  });

  it('an end marks the held draft ended at the time it was heard; another id is not its end', () => {
    const held: HeldDraft = { id: 'd1', text: 'Hello' };
    expect(reduceDraft(held, end('d1'), 77)).toEqual({ id: 'd1', text: 'Hello', ended: true, endedAt: 77 });
    expect(reduceDraft(held, end('other'), 77)).toBe(held);
    expect(reduceDraft(null, end('d1'), 77)).toBeNull();
  });

  it('a frame with neither text nor end changes nothing', () => {
    const held: HeldDraft = { id: 'd1', text: 'Hello' };
    expect(reduceDraft(held, { sessionId: 'F1', id: 'd1', at } as SessionReplyDraft, 1)).toBe(held);
  });
});

describe('draftCovers', () => {
  const draft: HeldDraft = { id: 'd1', text: '**Done.** The build is green, see `log`.' };

  it('normalises to lowercase letters and digits', () => {
    expect(normalizeForCover('**Done.** The build, 42!')).toBe('donethebuild42');
  });

  it('is covered by an assistant row after the last user row that starts with the draft', () => {
    const rows = [user('u1'), assistant('a1', 'Done. The build is green, see log. And more.')];
    expect(draftCovers(rows, draft)?.id).toBe('a1');
  });

  it('is not covered by a row from an earlier turn, a user row, or a different reply', () => {
    expect(draftCovers([assistant('a0', 'Done. The build is green, see log.'), user('u1')], draft)).toBeUndefined();
    expect(
      draftCovers([user('u1'), { id: 'u2', kind: 'user', text: 'done the build is green see log' }], draft),
    ).toBeUndefined();
    expect(draftCovers([user('u1'), assistant('a1', 'Something else entirely.')], draft)).toBeUndefined();
  });

  it('compares only the first 60 normalised characters', () => {
    const long: HeldDraft = { id: 'd', text: 'a'.repeat(COVER_PREFIX_CHARS) + ' still growing' };
    expect(draftCovers([assistant('a1', 'a'.repeat(COVER_PREFIX_CHARS) + ' different tail')], long)?.id).toBe('a1');
  });

  it('a draft with nothing to match is covered by nothing', () => {
    expect(draftCovers([assistant('a1', 'anything')], { id: 'd', text: '…' })).toBeUndefined();
  });

  it('searches the whole transcript when there is no user row', () => {
    expect(draftCovers([assistant('a1', 'Done. The build is green, see log.')], draft)?.id).toBe('a1');
  });
});

describe('withDraft', () => {
  const draft: HeldDraft = { id: 'd1', text: 'Working on it, one moment' };
  const none: DraftMemory = new Map();

  it('draws nothing extra without a draft', () => {
    const rows = [user('u1')];
    expect(withDraft(rows, null, none, 0)).toEqual({ entries: rows, memory: none });
  });

  it('appends the uncovered draft as the last assistant row, before undelivered ledger rows', () => {
    const drawn = withDraft([user('u1'), assistant('a0', 'earlier'), ledger('L1')], draft, none, 0);
    expect(drawn.entries.map(e => e.id)).toEqual(['u1', 'a0', draftRowId('d1'), 'L1']);
    expect(drawn.entries[2]).toEqual({ id: 'draft:d1', kind: 'assistant', text: draft.text });
  });

  it('puts the draft first in an empty transcript', () => {
    expect(withDraft([], draft, none, 0).entries.map(e => e.id)).toEqual(['draft:d1']);
  });

  it('drops the draft in the same call the covering row appears, and stamps that row', () => {
    const before = withDraft([user('u1')], draft, none, 0);
    expect(before.entries.some(e => e.id === 'draft:d1')).toBe(true);
    const after = withDraft(
      [user('u1'), assistant('a1', 'Working on it, one moment please.')],
      draft,
      before.memory,
      0,
    );
    expect(after.entries.map(e => e.id)).toEqual(['u1', 'a1']);
    expect(after.entries[1]?.speechId).toBe('draft:d1');
    expect(after.memory.get('d1')?.covering).toBe('a1');
  });

  it('keeps stamping the covering row after the draft is gone or replaced', () => {
    const first = withDraft([user('u1')], draft, none, 0);
    const rows = [user('u1'), assistant('a1', 'Working on it, one moment please.')];
    const covered = withDraft(rows, draft, first.memory, 0);
    const later = withDraft(rows, null, covered.memory, 0);
    expect(later.entries[1]?.speechId).toBe('draft:d1');
    const next = withDraft(rows, { id: 'd2', text: 'Next block' }, covered.memory, 0);
    expect(next.entries.map(e => [e.id, e.speechId])).toEqual([
      ['u1', undefined],
      ['a1', 'draft:d1'],
      ['draft:d2', undefined],
    ]);
  });

  it('a remembered row that is not in the transcript stamps nothing', () => {
    const drawn = withDraft([user('u1')], null, new Map([['d9', { before: new Set<string>(), covering: 'gone' }]]), 0);
    expect(drawn.entries).toEqual([user('u1')]);
  });

  it('drops an ended, never-covered draft 10 s after it ended', () => {
    const ended: HeldDraft = { ...draft, ended: true, endedAt: 1_000 };
    expect(withDraft([user('u1')], ended, none, 1_000 + DRAFT_LINGER_MS - 1).entries).toHaveLength(2);
    expect(withDraft([user('u1')], ended, none, 1_000 + DRAFT_LINGER_MS).entries).toHaveLength(1);
  });

  it('drops an ended, never-covered draft when a newer turn-opening row appears — by row id, never by clock', () => {
    const ended: HeldDraft = { ...draft, ended: true, endedAt: 1_000 };
    // The daemon's `at` is far in the future of this device's clock: it must not matter.
    const first = withDraft([user('u1', 9_999_999)], ended, none, 2_000);
    expect(first.entries).toHaveLength(2);
    expect(withDraft([user('u1', 9_999_999)], ended, first.memory, 3_000).entries).toHaveLength(2);
    expect(withDraft([user('u1', 1), user('u2', 1)], ended, first.memory, 3_000).entries.map(e => e.id)).toEqual([
      'u1',
      'u2',
    ]);
    expect(withDraft([user('u1'), ledger('L1')], ended, first.memory, 3_000).entries.map(e => e.id)).toEqual([
      'u1',
      'L1',
    ]);
  });

  it('keeps the oldest memories out once a chat has remembered too many', () => {
    let memory: DraftMemory = none;
    for (let n = 0; n < 70; n += 1) {
      const text = `block number ${String(n)} text`;
      const held = { id: `d${String(n)}`, text };
      memory = withDraft([user('u')], held, memory, 0).memory;
      memory = withDraft([user('u'), assistant(`a${String(n)}`, text)], held, memory, 0).memory;
    }
    expect(memory.size).toBe(64);
    expect(memory.has('d0')).toBe(false);
    expect(memory.has('d69')).toBe(true);
  });
});

describe('a row never covers a draft it was already there before', () => {
  const none: DraftMemory = new Map();
  const logs = '<voice>Let me check the logs.</voice>';

  it("multi-block turn: an earlier block does not cover the next block's short first frame, and is not restamped", () => {
    const rows = [user('u1'), assistant('a1', logs), tool('t1'), assistant('a2', 'Reading the file now.'), tool('t2')];
    const d3 = reduceDraft(null, piece('d3', 0, '<voice>Let me'), 1);
    expect(d3).not.toBeNull();
    if (d3 === null) return;
    const first = withDraft(rows, d3, none, 0);
    // So far it only repeats how a1 begins (it could be a late reading of the screen): drawn once it differs.
    expect(first.entries.map(e => [e.id, e.speechId])).toEqual([
      ['u1', undefined],
      ['a1', undefined],
      ['t1', undefined],
      ['a2', undefined],
      ['t2', undefined],
    ]);
    // It grows; the earlier block still stays out of it.
    const grown = reduceDraft(d3, piece('d3', 13, ' see what the build says.</voice>'), 2) ?? d3;
    const second = withDraft(rows, grown, first.memory, 0);
    expect(second.entries.at(-1)?.id).toBe('draft:d3');
    expect(second.entries.some(e => e.speechId !== undefined)).toBe(false);
    // Its own message lands: THAT row covers it, in the same call the draft goes.
    const landed = [...rows, assistant('a3', '<voice>Let me see what the build says.</voice> Done.')];
    const third = withDraft(landed, grown, second.memory, 0);
    expect(third.entries.map(e => [e.id, e.speechId])).toEqual([
      ['u1', undefined],
      ['a1', undefined],
      ['t1', undefined],
      ['a2', undefined],
      ['t2', undefined],
      ['a3', 'draft:d3'],
    ]);
  });

  it('a send still landing (a ledger row) opens the turn: the previous answer cannot cover the new draft', () => {
    const old = assistant('a0', '<voice>I looked at it.</voice> All fine.');
    // The draft is first held AFTER the send's ledger row but the old answer ALSO sits before it.
    const rows = [user('u0'), old, ledger('L1')];
    const tiny: HeldDraft = { id: 'd9', text: '<voice>I' };
    const first = withDraft(rows, tiny, none, 0);
    expect(first.entries.map(e => [e.id, e.speechId])).toEqual([
      ['u0', undefined],
      ['a0', undefined],
      ['draft:d9', undefined],
      ['L1', undefined],
    ]);
    // Handed to the rule directly, a ledger row the chat held before the draft opens the turn: nothing before it can cover.
    expect(draftCovers(rows, tiny, new Set(['u0', 'a0', 'L1']))).toBeUndefined();
    // The send lands as the person's row; the reply's own message covers the draft.
    const landed = [user('u0'), old, user('u1'), assistant('a1', '<voice>I looked at it again.</voice>')];
    const second = withDraft(landed, tiny, first.memory, 0);
    expect(second.entries.map(e => [e.id, e.speechId])).toEqual([
      ['u0', undefined],
      ['a0', undefined],
      ['u1', undefined],
      ['a1', 'draft:d9'],
    ]);
  });

  it("a send made WHILE the reply grows does not open the turn: the reply's own message still covers the draft", () => {
    const turn = [user('u0'), user('u1')];
    const growing: HeldDraft = { id: 'd5', text: '<voice>On it.</voice>\n\nLooking' };
    const first = withDraft(turn, growing, none, 0);
    // The person queues another send; its ledger row was NOT held when the draft was first held.
    const queued = [...turn, ledger('send:q1')];
    const second = withDraft(queued, growing, first.memory, 0);
    expect(second.entries.map(e => e.id)).toEqual(['u0', 'u1', 'draft:d5', 'send:q1']);
    // The reply's real message lands BEFORE the queued row: it covers the draft (no duplicate, stamped for Voice).
    const landed = [...turn, assistant('a5', `${growing.text} at it.`), ledger('send:q1')];
    const third = withDraft(landed, growing, second.memory, 0);
    expect(third.entries.map(e => [e.id, e.speechId])).toEqual([
      ['u0', undefined],
      ['u1', undefined],
      ['a5', 'draft:d5'],
      ['send:q1', undefined],
    ]);
    // Voice keys a row by `speechId ?? id` and speaks a key once: the draft row and the real message share one key.
    const keyOf = (rows: readonly TranscriptEntry[]) =>
      rows.filter(e => e.kind === 'assistant').map(e => e.speechId ?? e.id);
    expect(keyOf(second.entries)).toEqual(['draft:d5']);
    expect(keyOf(third.entries)).toEqual(['draft:d5']);
    // Ended and covered: nothing lingers.
    const ended: HeldDraft = { ...growing, ended: true, endedAt: 0 };
    expect(withDraft(landed, ended, third.memory, 20_000).entries.map(e => e.id)).toEqual([
      'u0',
      'u1',
      'a5',
      'send:q1',
    ]);
    // Handed to the rule directly: only a ledger row in `before` opens the turn.
    expect(draftCovers(landed, growing, new Set(['u0', 'u1']))?.id).toBe('a5');
    expect(draftCovers(landed, growing, new Set(['u0', 'u1', 'send:q1']))).toBeUndefined();
  });

  it('a row covers at most one draft and a stamp already set is never overwritten', () => {
    const rows0 = [user('u1')];
    const d1: HeldDraft = { id: 'd1', text: 'Same words here' };
    const d2: HeldDraft = { id: 'd2', text: 'Same words here' };
    const m1 = withDraft(rows0, d1, none, 0).memory;
    const rows = [...rows0, assistant('a1', 'Same words here, and more.')];
    const m2 = withDraft(rows, d1, m1, 0);
    expect(m2.entries[1]?.speechId).toBe('draft:d1');
    // A second draft with the same start sees a1 in its snapshot; and even a snapshot without it may not take a1.
    const m3 = withDraft(rows, d2, new Map([...m2.memory, ['d2', { before: new Set(['u1']) }]]), 0);
    expect(m3.entries.map(e => [e.id, e.speechId])).toEqual([
      ['u1', undefined],
      ['a1', 'draft:d1'],
      ['draft:d2', undefined],
    ]);
    expect(m3.memory.get('d1')?.covering).toBe('a1');
    expect(m3.memory.get('d2')?.covering).toBeUndefined();
  });

  it('a remembered covering row that this read does not hold keeps its stamp and the draft is drawn again', () => {
    const memory: DraftMemory = new Map([['d1', { before: new Set<string>(), covering: 'a-gone' }]]);
    const drawn = withDraft([user('u1')], { id: 'd1', text: 'Hello there' }, memory, 0);
    expect(drawn.entries.map(e => e.id)).toEqual(['u1', 'draft:d1']);
    expect(drawn.memory.get('d1')?.covering).toBe('a-gone');
  });

  it('with no frames the very same array comes back', () => {
    const rows = [user('u1'), assistant('a1', 'Hi')];
    expect(withDraft(rows, null, none, 0).entries).toBe(rows);
  });
});

describe('reduceDraft carries the draft turn', () => {
  it("keeps the turn through growth and end, and takes a new draft's turn from its first piece", () => {
    const first = reduceDraft(null, { ...piece('t:0', 0, 'Hello'), turn: 't' }, 1);
    expect(first).toEqual({ id: 't:0', turn: 't', text: 'Hello' });
    const grown = reduceDraft(first, piece('t:0', 5, '!'), 2);
    expect(grown).toEqual({ id: 't:0', turn: 't', text: 'Hello!' });
    expect(reduceDraft(grown, end('t:0'), 3)).toEqual({
      id: 't:0',
      turn: 't',
      text: 'Hello!',
      ended: true,
      endedAt: 3,
    });
    expect(reduceDraft(grown, { ...piece('u:0', 0, 'New'), turn: 'u' }, 4)).toEqual({
      id: 'u:0',
      turn: 'u',
      text: 'New',
    });
  });
});
