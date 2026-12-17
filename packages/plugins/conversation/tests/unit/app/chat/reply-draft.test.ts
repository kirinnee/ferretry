import { describe, expect, it } from 'bun:test';
import type { SessionReplyDraft } from '@ferretry/core-ferrets/contract';
import {
  COVER_PREFIX_CHARS,
  DRAFT_LINGER_MS,
  draftCovers,
  draftRowId,
  type HeldDraft,
  normalizeForCover,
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
  const none = new Map<string, string>();

  it('draws nothing extra without a draft', () => {
    const rows = [user('u1')];
    expect(withDraft(rows, null, none, 0)).toEqual({ entries: rows, memory: none });
  });

  it('appends the uncovered draft as the last assistant row, before undelivered ledger rows', () => {
    const ledger = { id: 'L1', kind: 'ledger', text: 'queued' } as TranscriptEntry;
    const drawn = withDraft([user('u1'), assistant('a0', 'earlier'), ledger], draft, none, 0);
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
    expect(after.memory.get('d1')).toBe('a1');
  });

  it('keeps stamping the covering row after the draft is gone or replaced', () => {
    const rows = [user('u1'), assistant('a1', 'Working on it, one moment please.')];
    const first = withDraft(rows, draft, none, 0);
    const later = withDraft(rows, null, first.memory, 0);
    expect(later.entries[1]?.speechId).toBe('draft:d1');
    const next = withDraft(rows, { id: 'd2', text: 'Next block' }, first.memory, 0);
    expect(next.entries.map(e => [e.id, e.speechId])).toEqual([
      ['u1', undefined],
      ['a1', 'draft:d1'],
      ['draft:d2', undefined],
    ]);
  });

  it('a remembered row that is not in the transcript stamps nothing', () => {
    const drawn = withDraft([user('u1')], null, new Map([['d9', 'gone']]), 0);
    expect(drawn.entries).toEqual([user('u1')]);
  });

  it('drops an ended, never-covered draft 10 s after it ended', () => {
    const ended: HeldDraft = { ...draft, ended: true, endedAt: 1_000 };
    expect(withDraft([user('u1')], ended, none, 1_000 + DRAFT_LINGER_MS - 1).entries).toHaveLength(2);
    expect(withDraft([user('u1')], ended, none, 1_000 + DRAFT_LINGER_MS).entries).toHaveLength(1);
  });

  it('drops an ended, never-covered draft when a newer user row appears', () => {
    const ended: HeldDraft = { ...draft, ended: true, endedAt: 1_000 };
    expect(withDraft([user('u1', 500)], ended, none, 2_000).entries).toHaveLength(2);
    expect(withDraft([user('u1', 500), user('u2', 1_500)], ended, none, 2_000).entries.map(e => e.id)).toEqual([
      'u1',
      'u2',
    ]);
  });

  it('keeps the oldest memories out once a chat has remembered too many', () => {
    let memory: ReadonlyMap<string, string> = none;
    for (let n = 0; n < 70; n += 1) {
      const text = `block number ${String(n)} text`;
      memory = withDraft(
        [user('u'), assistant(`a${String(n)}`, text)],
        { id: `d${String(n)}`, text },
        memory,
        0,
      ).memory;
    }
    expect(memory.size).toBe(64);
    expect(memory.has('d0')).toBe(false);
    expect(memory.has('d69')).toBe(true);
  });
});
