import { describe, expect, test } from 'bun:test';
import { placeLedgerRows } from '../../../../app/chat/ledger-placement.ts';
import type { LedgerSendRecord } from '../../../../app/chat/send-ledger.ts';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';

/** Voice mode's entry and exit are the machine's own messages: the chip row is the whole of them, never a bubble with ticks. */
const T0 = Date.parse('2026-12-13T10:00:00.000Z');
const iso = (offsetMs: number): string => new Date(T0 + offsetMs).toISOString();

const send = (message: string, fate: LedgerSendRecord['fate'], sendId = 'voice-1'): LedgerSendRecord => ({
  sendId,
  acceptedAt: iso(0),
  fateAt: iso(1_000),
  message,
  attachmentIds: [],
  fate,
  path: 'direct',
});

const chip = (text: string): TranscriptEntry => ({ id: 'row-1', kind: 'system', text, at: T0 + 500 });

const ENTRY = '(voice mode on) Speak a short reply first.';
const EXIT = '(voice mode off) Voice mode is over. No reply is needed to this message.';

describe('the send ledger and voice mode’s own messages', () => {
  test.each([
    ['entry', ENTRY, 'Voice mode on'],
    ['exit', EXIT, 'Voice mode off'],
  ])('the %s message is the chip row alone, never a bubble with ticks', (_kind, message, label) => {
    for (const fate of ['accepted', 'queued', 'delivered'] as const) {
      const rows = placeLedgerRows([chip(label)], [send(message, fate)], T0 + 2_000);
      expect(rows.map(entry => entry.kind)).toEqual(['system']);
      expect(rows.some(entry => entry.send !== undefined || entry.ledger !== undefined)).toBe(false);
    }
  });

  test('a person’s own words are still a bubble', () => {
    const rows = placeLedgerRows([], [send('hello', 'accepted', 'typed-1')], T0 + 2_000);
    expect(rows.map(entry => entry.kind)).toEqual(['ledger']);
  });

  test('a spoken turn is still a bubble (only entry and exit are quiet)', () => {
    const rows = placeLedgerRows([], [send('(voice) check the logs', 'accepted', 'spoken-1')], T0 + 2_000);
    expect(rows.map(entry => entry.kind)).toEqual(['ledger']);
  });
});
