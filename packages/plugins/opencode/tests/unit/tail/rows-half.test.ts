import { describe, expect, test } from 'bun:test';
import type { RawRow } from '@ferretry/core-ferrets/contract';
import { OPENCODE_ROWS, opencodeRowsHalf } from '../../../tail/lib/rows-half.ts';
import { encodeCursor, EMPTY_CURSOR } from '../../../tail/lib/cursor.ts';

const row = (table: RawRow['table'], columns: Record<string, unknown>): RawRow => ({ table, columns });

describe('what OpenCode lets the Tail host read', () => {
  test('names three tables, plain words, and none of the owner’s credential tables', () => {
    const names = JSON.stringify(OPENCODE_ROWS);
    for (const word of ['credential', 'account', 'control_account', 'token', 'secret'])
      expect(names).not.toContain(word);
    expect([OPENCODE_ROWS.session.table, OPENCODE_ROWS.messages.table, OPENCODE_ROWS.parts.table]).toEqual([
      'session_v2',
      'session_message',
      'session_part',
    ]);
  });

  test('the plan is the translator’s own cursor: from the start with none, from its mark and open messages with one', () => {
    expect(opencodeRowsHalf.plan(undefined)).toEqual({ mark: 0, openMessages: [] });
    expect(opencodeRowsHalf.plan('')).toEqual({ mark: 0, openMessages: [] });
    expect(opencodeRowsHalf.plan(encodeCursor({ ...EMPTY_CURSOR, mark: 40, open: ['msg_1'] }))).toEqual({
      mark: 40,
      openMessages: ['msg_1'],
    });
  });
});

describe('raw rows become the translator’s rows', () => {
  test('a message, a part and the session, with the JSON column parsed', () => {
    const events = opencodeRowsHalf.events([
      row('message', { id: 'm1', type: 'user', time_updated: 5, data: '{"text":"hi"}' }),
      row('part', { message_id: 'm1', ordinal: 2, type: 'tool', call_id: 'c1', time_updated: 6, data: '{"a":1}' }),
      row('session', { time_busy: 7, time_idle: null, idle_outcome: null, time_updated: 8 }),
    ]);
    expect(events).toEqual([
      { table: 'message', id: 'm1', type: 'user', timeUpdated: 5, data: { text: 'hi' } },
      { table: 'part', messageId: 'm1', ordinal: 2, type: 'tool', callId: 'c1', timeUpdated: 6, data: { a: 1 } },
      { table: 'session', timeBusy: 7, timeIdle: null, idleOutcome: null, timeUpdated: 8 },
    ]);
  });

  test('a column that is not JSON, or not text, is data the translator cannot read, not a row lost', () => {
    const events = opencodeRowsHalf.events([
      row('message', { id: 'm1', type: 'user', time_updated: 5, data: '{not json' }),
      row('message', { id: 'm2', time_updated: 5, data: 42 }),
      row('part', { message_id: 'm1', ordinal: 0, time_updated: 6, data: null }),
    ]);
    expect(events).toEqual([
      { table: 'message', id: 'm1', type: 'user', timeUpdated: 5, data: undefined },
      { table: 'message', id: 'm2', type: '', timeUpdated: 5, data: undefined },
      { table: 'part', messageId: 'm1', ordinal: 0, type: '', callId: null, timeUpdated: 6, data: undefined },
    ]);
  });

  test('a row without its key or its time is not a row; the session row’s optional columns may be absent', () => {
    expect(
      opencodeRowsHalf.events([
        row('message', { type: 'user', time_updated: 5 }),
        row('message', { id: 'm1', time_updated: 'later' }),
        row('message', { id: 'm1', time_updated: -1 }),
        row('part', { ordinal: 1, time_updated: 5 }),
        row('part', { message_id: 'm1', ordinal: 'x', time_updated: 5 }),
        row('session', { time_updated: 9, idle_outcome: 'done' }),
      ]),
    ).toEqual([{ table: 'session', timeBusy: null, timeIdle: null, idleOutcome: 'done', timeUpdated: 9 }]);
  });
});
