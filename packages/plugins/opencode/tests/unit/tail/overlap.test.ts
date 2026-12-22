/**
 * The host reads again from a little before the mark (a late commit, a clock that stepped back). A read again must cost a read and
 * nothing else: no older usage over a newer one, no earlier turn over a later one, even when the ids of
 * what was read have long since left the cursor's `done` list (more than MAX_DONE records inside the window).
 */
import { describe, expect, test } from 'bun:test';
import { decodeCursor, digestOf, MAX_DONE } from '../../../tail/lib/cursor.ts';
import type { OpenCodeRow, SessionRow } from '../../../tail/lib/rows.ts';
import { message, translate } from './support.ts';

const T = 1_797_000_000_000;
const user = (id: string, at: number) =>
  message(id, 'user', T + at, { time: { created: T + at }, text: `words of ${id}` });
const finished = (id: string, at: number, input: number, output: number) =>
  message(id, 'assistant', T + at, {
    time: { created: T + at - 5, completed: T + at },
    finish: 'stop',
    content: [],
    tokens: { input, output },
  });
const session = (busy: number | null, idle: number | null, at: number): SessionRow => ({
  table: 'session',
  timeBusy: busy,
  timeIdle: idle,
  idleOutcome: null,
  timeUpdated: T + at,
});

/** Enough user rows, one batch each, that every earlier id has left `done`. */
function flooded(first: OpenCodeRow, firstAt: number) {
  let out = translate([first]);
  const rows = Array.from({ length: MAX_DONE + 20 }, (_, index) =>
    user(`flood${String(index).padStart(3, '0')}`, firstAt + 1 + index),
  );
  for (const row of rows) out = translate([row], out.cursor);
  return out;
}

describe('a row read again after its id has left the cursor', () => {
  test('the proof of a send is the log’s to deduplicate: the translator proves a record it writes again, the same record under the same id', () => {
    const first = translate([user('u0', 1)]);
    expect(first.proofs).toHaveLength(1);
    const out = flooded(user('u0', 1), 1);
    expect(decodeCursor(out.cursor)?.done).toHaveLength(MAX_DONE);
    expect(decodeCursor(out.cursor)?.done).not.toContain(digestOf('u0'));
    // The id is written again and the log answers `duplicate`: the runtime tells a proof only for an appended record.
    const again = translate([user('u0', 1)], out.cursor);
    expect(again.records.map(record => record.recordId)).toEqual(['u0']);
    expect(again.proofs).toEqual([{ key: 'u0', recordId: 'u0', via: 'transcript' }]);
  });

  test('a send that is new still has its proof once, after the flood', () => {
    const out = flooded(user('u0', 1), 1);
    const fresh = translate([user('later', 5_000)], out.cursor);
    expect(fresh.proofs).toEqual([{ key: 'later', recordId: 'later', via: 'transcript' }]);
  });

  test('usage does not move back to an older finished message', () => {
    const newer = translate([finished('a2', 400, 50, 60)]);
    expect(newer.registers).toMatchObject([{ register: 'usage', value: { inputTokens: 50, outputTokens: 60 } }]);
    let out = newer;
    for (let index = 0; index < MAX_DONE + 20; index += 1)
      out = translate([user(`f${index}`, 500 + index)], out.cursor);
    const older = translate([finished('a1', 100, 11, 7)], out.cursor);
    expect(older.registers.filter(op => op.register === 'usage')).toEqual([]);
  });

  test('usage that is newer still moves forward', () => {
    const first = translate([finished('a1', 100, 11, 7)]);
    const second = translate([finished('a2', 200, 20, 9)], first.cursor);
    expect(second.registers).toMatchObject([{ register: 'usage', value: { inputTokens: 20, outputTokens: 9 } }]);
  });

  test('the turn does not go back to an earlier session row', () => {
    const idle = translate([session(T + 2, T + 6, 300)]);
    expect(idle.registers).toMatchObject([{ register: 'turn', value: { state: 'idle' } }]);
    const stale = translate([session(T + 2, null, 200)], idle.cursor);
    expect(stale.registers).toEqual([]);
    expect(decodeCursor(stale.cursor)?.turn).toBe('i');
    // A later one still moves it.
    const working = translate([session(T + 8, T + 6, 400)], stale.cursor);
    expect(working.registers).toMatchObject([{ register: 'turn', value: { state: 'working' } }]);
  });
});

describe('the cursor’s extra fields', () => {
  test('a cursor without the usage and session times reads as zero, and they are written; a cursor of the earlier shape starts afresh', () => {
    const short = JSON.stringify({ v: 2, m: 5, s: [], o: [], d: [], x: [], k: 0 });
    const out = translate([user('u', 6)], short);
    expect(out.proofs).toHaveLength(1);
    expect(decodeCursor(out.cursor)).toMatchObject({ usageAt: 0, sessionAt: 0, lost: [] });
    // No back-compat: a v1 cursor (ids and times, a floor) is not read.
    expect(decodeCursor(JSON.stringify({ v: 1, m: 5, s: [], o: [], d: [], f: 0, k: 0 }))).toBeUndefined();
  });
});
