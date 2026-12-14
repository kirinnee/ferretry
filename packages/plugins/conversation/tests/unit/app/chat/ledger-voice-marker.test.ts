import { describe, expect, test } from 'bun:test';
import { placeLedgerRows } from '../../../../app/chat/ledger-placement.ts';
import type { LedgerSendRecord } from '../../../../app/chat/send-ledger.ts';

/** A spoken turn carrying the ON marker has the person's own words: it is their bubble, never a system row. */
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

describe('the send ledger and voice mode’s markers', () => {
  test('a turn carrying the ON marker is the person’s bubble, in every fate', () => {
    for (const fate of ['accepted', 'queued', 'delivered'] as const) {
      const rows = placeLedgerRows([], [send('(voice mode on) (voice) check the logs', fate)], T0 + 2_000);
      expect(rows.map(entry => entry.kind)).toEqual(['ledger']);
    }
  });

  test('a person’s own words are still a bubble', () => {
    const rows = placeLedgerRows([], [send('hello', 'accepted', 'typed-1')], T0 + 2_000);
    expect(rows.map(entry => entry.kind)).toEqual(['ledger']);
  });

  test('a spoken turn is a bubble', () => {
    const rows = placeLedgerRows([], [send('(voice) check the logs', 'accepted', 'spoken-1')], T0 + 2_000);
    expect(rows.map(entry => entry.kind)).toEqual(['ledger']);
  });
});
