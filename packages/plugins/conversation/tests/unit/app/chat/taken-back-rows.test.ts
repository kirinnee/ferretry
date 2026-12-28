import { describe, expect, test } from 'bun:test';
import { drawConversation, emptyDrawMemory } from '../../../../app/chat/conversation-draw.ts';
import { placeLedgerRows, sendRowId } from '../../../../app/chat/ledger-placement.ts';
import type { LedgerSendRecord } from '../../../../app/chat/send-ledger.ts';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';

/**
 * A spoken message stopped before its first answer: Claude takes it back into its box, Ferretry sends it again, and Claude's
 * file keeps both rows (seen with a real Claude, 2026-12-26: rows at 0.05 s and 3.4 s, pressed again at 3.6 s, settled at 6.3 s).
 */
const T0 = Date.parse('2026-10-21T09:00:00.000Z');
const iso = (ms: number): string => new Date(T0 + ms).toISOString();
const WORDS = '(voice) Water the ferns.';

const send = (extra: Partial<LedgerSendRecord> = {}): LedgerSendRecord => ({
  sendId: 'voice-1',
  acceptedAt: iso(0),
  message: WORDS,
  attachmentIds: [],
  fate: 'delivered',
  path: 'direct',
  senderKind: 'human',
  attempt: 1,
  attemptAt: iso(3_632),
  fateAt: iso(6_334),
  evidence: { key: 'second', observedAt: iso(3_384) },
  ...extra,
});
const row = (id: string, ms: number, extra: Partial<TranscriptEntry> = {}): TranscriptEntry => ({
  id,
  records: [id],
  kind: 'user',
  text: WORDS,
  at: T0 + ms,
  ...extra,
});
const DROPPED = row('dropped', 52);
const LIVE = row('live', 3_384);
const NEXT = row('next', 3_745, { text: '(voice) And the moss.' });
const nextSend = send({
  sendId: 'voice-2',
  message: '(voice) And the moss.',
  acceptedAt: iso(3_657),
  attemptAt: iso(3_657),
  evidence: { key: 'next', observedAt: iso(3_745) },
});
const ids = (rows: readonly TranscriptEntry[]) => rows.map(entry => entry.id);
const place = (rows: readonly TranscriptEntry[], records: readonly LedgerSendRecord[]) =>
  placeLedgerRows(rows, records, T0 + 10_000);

describe('a message the harness took back and Ferretry sent again', () => {
  test('is one line, and the line that stays wears the send: its fate, its time and its key', () => {
    const drawn = place([DROPPED, LIVE, NEXT], [send(), nextSend]);
    expect(ids(drawn)).toEqual([sendRowId('voice-1'), sendRowId('voice-2')]);
    expect(drawn[0]?.send?.fate).toBe('delivered');
    expect(drawn[0]?.at).toBe(LIVE.at);
  });

  test('is one line before the second row is confirmed too, while its record still names the dropped one', () => {
    const open = send({ fate: 'accepted', fateAt: undefined, evidence: { key: 'first', observedAt: iso(60) } });
    const drawn = place([DROPPED, LIVE], [open]);
    expect(ids(drawn)).toEqual([sendRowId('voice-1')]);
    expect(drawn[0]?.at).toBe(LIVE.at);
  });

  test('keeps one key while it is drawn live, so the dropped line leaves without a reload', () => {
    const first = send({ attemptAt: iso(0), fateAt: iso(2_000), evidence: { key: 'first', observedAt: iso(60) } });
    const one = drawConversation([DROPPED], [first], null, emptyDrawMemory(), T0 + 2_500);
    const open = send({ fate: 'accepted', fateAt: undefined, evidence: { key: 'first', observedAt: iso(60) } });
    const two = drawConversation([DROPPED, LIVE], [open], null, one.memory, T0 + 3_700);
    const done = drawConversation([DROPPED, LIVE], [send()], null, two.memory, T0 + 7_000);
    expect([one, two, done].map(drawn => ids(drawn.entries))).toEqual(
      Array.from({ length: 3 }, () => [sendRowId('voice-1')]),
    );
  });

  test('taken back twice is still one line', () => {
    const drawn = place([DROPPED, row('again', 1_800), LIVE], [send()]);
    expect(ids(drawn)).toEqual([sendRowId('voice-1')]);
    expect(drawn[0]?.records).toEqual(['dropped', 'again', 'live']);
  });

  test('is still found by a search that names the dropped record', () => {
    expect(place([DROPPED, LIVE], [send()])[0]?.records).toEqual(['dropped', 'live']);
  });

  test('cut by the edge of the loaded history: whichever row is loaded is drawn, never none', () => {
    for (const rows of [[DROPPED], [LIVE]]) expect(ids(place(rows, [send()]))).toEqual([sendRowId('voice-1')]);
  });

  test('keeps the picture it carries', () => {
    const images = [{ handle: { recordOffset: 10, recordLength: 20, ordinal: 0 } }];
    const drawn = place([row('dropped', 52, { images }), row('live', 3_384, { images })], [send()]);
    expect(drawn.map(entry => entry.images)).toEqual([images]);
  });
});

describe('both rows stay when nothing proves the first one was dropped', () => {
  const both: readonly [string, readonly TranscriptEntry[], readonly LedgerSendRecord[]][] = [
    [
      'the person really sent the same words twice: two sends',
      [DROPPED, LIVE],
      [send(), send({ sendId: 'voice-3', acceptedAt: iso(3_300), attemptAt: iso(3_300) })],
    ],
    ['the send was pressed once', [DROPPED, LIVE], [send({ attemptAt: iso(0) })]],
    ['the record says nothing of a second press', [DROPPED, LIVE], [send({ attemptAt: undefined })]],
    [
      'Enter took late and the person typed the same words again: the proof names the first row',
      [DROPPED, LIVE],
      [send({ evidence: { key: 'first', observedAt: iso(52) } })],
    ],
    [
      'it is still open and nothing has proved it yet',
      [DROPPED, LIVE],
      [send({ fate: 'accepted', fateAt: undefined, evidence: undefined })],
    ],
    ['the proof carries no time', [DROPPED, LIVE], [send({ evidence: { key: 'second' } })]],
    ['it was sent again as a new attempt', [DROPPED, LIVE], [send({ attempt: 2 })]],
    ['the agent answered between', [DROPPED, row('answer', 900, { kind: 'assistant', text: 'Done.' }), LIVE], [send()]],
    ['another message stands between', [DROPPED, row('other', 900, { text: 'wait' }), LIVE], [send()]],
    [
      'a hole in the log stands between',
      [DROPPED, row('gap', 900, { kind: 'notice', text: 'missing' }), LIVE],
      [send()],
    ],
    ['the first row was written before the send', [row('older', -900), LIVE], [send()]],
    ['the first row was written after the second press', [row('late', 3_700), row('later', 3_900)], [send()]],
    ['other words', [row('dropped', 52, { text: '(voice) Water the moss.' }), LIVE], [send()]],
    [
      'one of them carries a picture',
      [row('dropped', 52, { images: [{ handle: { recordOffset: 1, recordLength: 2, ordinal: 0 } }] }), LIVE],
      [send()],
    ],
    ['no record of the send is left', [DROPPED, LIVE], []],
  ];
  test.each(both)('%s', (_why, rows, records) => {
    const drawn = place(rows, records);
    const shown = new Set(drawn.flatMap(entry => entry.records ?? []));
    expect(rows.every(entry => shown.has(entry.id))).toBe(true);
    expect(drawn.filter(entry => entry.kind !== 'ledger')).toHaveLength(rows.length);
  });
});
