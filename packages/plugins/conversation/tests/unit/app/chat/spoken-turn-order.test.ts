import { describe, expect, test } from 'bun:test';
import { placeLedgerRows, sendRowId } from '../../../../app/chat/ledger-placement.ts';
import { type HeldDraft, withDraft } from '../../../../app/chat/reply-draft.ts';
import type { LedgerSendRecord } from '../../../../app/chat/send-ledger.ts';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';

/**
 * V5 (owner, 2026-12-17): "our message (after we say) should be before they reply us". A spoken turn is drawn in the
 * conversation, before any reply written after it was sent — whatever order the browser learns things in, and the same
 * after a reload (the placement is a pure function of the rows and the ledger).
 */
const T0 = Date.parse('2026-12-17T10:00:00.000Z');
const iso = (offsetMs: number): string => new Date(T0 + offsetMs).toISOString();

const spoken = (overrides: Partial<LedgerSendRecord> = {}): LedgerSendRecord => ({
  sendId: 'stream-1:3',
  acceptedAt: iso(0),
  message: '(voice) check the logs',
  attachmentIds: [],
  fate: 'accepted',
  path: 'direct',
  ...overrides,
});

const row = (id: string, kind: TranscriptEntry['kind'], offset?: number, text = id): TranscriptEntry => ({
  id,
  kind,
  text,
  ...(offset === undefined ? {} : { at: T0 + offset }),
});

const ids = (rows: readonly TranscriptEntry[]): string[] => rows.map(entry => entry.id);
const ledgerId = sendRowId('stream-1:3');

describe('a spoken turn that has not landed in the transcript yet', () => {
  test('sits before a reply the ferret wrote after the turn was sent', () => {
    const rows = placeLedgerRows(
      [row('old', 'user', -60_000), row('reply', 'assistant', 1_500)],
      [spoken()],
      T0 + 2_000,
    );
    expect(ids(rows)).toEqual(['old', ledgerId, 'reply']);
  });

  test('sits before the tool calls and the reply written after it, in every fate it can still be shown in', () => {
    for (const fate of ['accepted', 'queued'] as const) {
      const rows = placeLedgerRows(
        [row('old', 'user', -60_000), row('tool', 'tool', 500), row('reply', 'assistant', 1_500)],
        [spoken({ fate })],
        T0 + 2_000,
      );
      expect(ids(rows)).toEqual(['old', ledgerId, 'tool', 'reply']);
    }
  });

  test('a delivered turn the transcript has not carried yet is still before the reply', () => {
    const rows = placeLedgerRows(
      [row('old', 'user', -60_000), row('reply', 'assistant', 1_500)],
      [spoken({ fate: 'delivered', fateAt: iso(1_000) })],
      T0 + 2_000,
    );
    expect(ids(rows)).toEqual(['old', ledgerId, 'reply']);
  });

  test('stays after the rows written before it, and last when nothing came after it', () => {
    expect(ids(placeLedgerRows([row('a', 'assistant', -5_000)], [spoken()], T0 + 1_000))).toEqual(['a', ledgerId]);
  });

  test('two spoken turns keep the order they were said in, each before the reply that follows them', () => {
    const second = spoken({ sendId: 'stream-1:4', acceptedAt: iso(800), message: '(voice) and the metrics' });
    const rows = placeLedgerRows([row('reply', 'assistant', 1_500)], [second, spoken()], T0 + 2_000);
    expect(ids(rows)).toEqual([ledgerId, sendRowId('stream-1:4'), 'reply']);
  });

  test('is the same after a reload: the same rows and ledger give the same order, in any ledger order', () => {
    const entries = [row('old', 'user', -60_000), row('reply', 'assistant', 1_500)];
    const first = placeLedgerRows(entries, [spoken()], T0 + 2_000);
    const again = placeLedgerRows(entries, [spoken()], T0 + 9_000);
    expect(ids(again)).toEqual(ids(first));
  });

  test('a typed message that is still travelling keeps its place under the conversation', () => {
    const typed = spoken({ sendId: 'typed-1', message: 'check the logs' });
    const rows = placeLedgerRows([row('reply', 'assistant', 1_500)], [typed], T0 + 2_000);
    expect(ids(rows)).toEqual(['reply', sendRowId('typed-1')]);
  });
});

describe('a spoken turn that lands after its reply began', () => {
  test('the transcript row it became is where the log wrote it, and the reply after it', () => {
    const rows = placeLedgerRows(
      [
        row('old', 'user', -60_000),
        row('mine', 'user', 700, '(voice) check the logs'),
        row('reply', 'assistant', 1_500),
      ],
      [spoken()],
      T0 + 2_000,
    );
    expect(rows.map(entry => entry.kind)).toEqual(['user', 'user', 'assistant']);
    expect(rows[1]?.send?.sendId).toBe('stream-1:3');
  });

  test('the reply that streams (the draft) is drawn after the spoken turn, not before it', () => {
    const placed = placeLedgerRows([row('old', 'user', -60_000)], [spoken()], T0 + 1_000);
    const draft: HeldDraft = { id: 'd1', text: 'Looking at the logs now' };
    const drawn = withDraft(placed, draft, new Map(), T0 + 1_200);
    expect(ids(drawn.entries)).toEqual(['old', ledgerId, 'draft:d1']);
  });

  test('a typed message still travelling stays under the draft (only spoken turns move)', () => {
    const typed = spoken({ sendId: 'typed-1', message: 'check the logs' });
    const placed = placeLedgerRows([row('old', 'user', -60_000)], [typed], T0 + 1_000);
    const drawn = withDraft(placed, { id: 'd1', text: 'Looking at the logs now' }, new Map(), T0 + 1_200);
    expect(ids(drawn.entries)).toEqual(['old', 'draft:d1', sendRowId('typed-1')]);
  });
});

describe('a spoken turn, then its reply draft, then the message that covers the draft', () => {
  test('is one assistant row, still after the spoken turn, stamped so Voice never speaks it twice', () => {
    const draft: HeldDraft = { id: 'd1', text: 'Looking at the logs now' };
    const user = row('old', 'user', -60_000);
    // 1. the spoken turn travels, the draft grows below it
    const placed = placeLedgerRows([user], [spoken()], T0 + 1_000);
    const first = withDraft(placed, draft, new Map(), T0 + 1_100);
    expect(ids(first.entries)).toEqual(['old', ledgerId, 'draft:d1']);
    // 2. the transcript carries the spoken turn and the reply message that covers the draft
    const landed = placeLedgerRows(
      [
        user,
        row('mine', 'user', 700, '(voice) check the logs'),
        row('reply', 'assistant', 1_500, 'Looking at the logs now, one moment.'),
      ],
      [spoken({ fate: 'delivered', fateAt: iso(900) })],
      T0 + 2_000,
    );
    const second = withDraft(landed, draft, first.memory, T0 + 2_100);
    expect(second.entries.map(entry => entry.kind)).toEqual(['user', 'user', 'assistant']);
    expect(second.entries.filter(entry => entry.kind === 'assistant')).toHaveLength(1);
    expect(second.entries[1]?.send?.sendId).toBe('stream-1:3');
    expect(second.entries[2]?.speechId).toBe('draft:d1');
  });
});
