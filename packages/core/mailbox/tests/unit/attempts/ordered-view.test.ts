import { expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import type { LedgerRecord } from '../../../contract/index.ts';
import type { SendEntry, StoredAttempt } from '../../../daemon/lib/attempts/rules.ts';
import { orderedTrackerRows } from '../../../daemon/lib/attempts/ordered-view.ts';

const at = instantFromEpochMs(1000);
const row = (sendId: string, change: Partial<LedgerRecord> = {}): LedgerRecord => ({
  sendId,
  acceptedAt: at,
  acceptedTurn: 0,
  path: 'direct',
  message: 'Invented words.',
  fate: 'accepted',
  ...change,
});
const attempt = (phase: StoredAttempt['phase']): SendEntry => ({
  sendId: 'tail',
  order: ['mcp-channel'],
  attempts: [{ n: 1, channel: 'mcp-channel', phase, at }],
});

test('prepared, unanswered or missing Tail attempts withhold only younger untouched Mailbox retries in the view', () => {
  const before = row('before', { untyped: true });
  const tail = row('tail', { owner: 'tail' });
  const after = row('after', { owner: 'mailbox', untyped: true });
  const typed = row('already-typed');
  const rows = [before, tail, after, typed];
  for (const entries of [[], [attempt('prepared')], [attempt('handed')]]) {
    const view = orderedTrackerRows(rows, entries);
    expect(view.map(row => row.passive === true)).toEqual([false, true, true, false]);
    expect(view[0]).toBe(before);
    expect(view[3]).toBe(typed);
    expect(tail.passive).toBeUndefined();
    expect(after.passive).toBeUndefined();
  }
});

test('an answered or uncertain Tail hand releases order without exposing the Tail row to the old Tracker', () => {
  const after = row('after', { untyped: true });
  for (const phase of ['acked', 'unknown', 'unconfirmed', 'proven', 'refused'] as const) {
    const view = orderedTrackerRows([row('tail', { owner: 'tail' }), after], [attempt(phase)]);
    expect(view[0]?.passive).toBe(true);
    expect(view[1]).toBe(after);
  }
});

test('closed Tail rows cannot fence a later Mailbox send, and ordinary/passive rows keep their references', () => {
  const passive = row('passive', { passive: true, untyped: true });
  const ordinary = row('ordinary', { untyped: true });
  expect(orderedTrackerRows([passive, ordinary], [])).toEqual([passive, ordinary]);
  for (const fate of ['delivered', 'withdrawn', 'cancelled', 'unaccounted', 'timed_out'] as const) {
    const view = orderedTrackerRows([row('tail', { owner: 'tail', fate }), passive, ordinary], []);
    expect(view[1]).toBe(passive);
    expect(view[2]).toBe(ordinary);
  }
});
