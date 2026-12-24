import { describe, expect, test } from 'bun:test';
import {
  type FollowJudgement,
  judgeFollowed,
  windowRecords,
} from '../../../daemon/lib/harness/followed-conversation.ts';

/**
 * The judgment of a conversation file Claude wrote, over records alone (no disk): lineage first, an older Claude's marks
 * second, and "no" for everything odd. Synthetic records only, shaped as Claude 2.1.353 writes them.
 */

const BOUND = '0b7e4c1a-1d2f-4c3b-9a8e-7f6d5c4b3a21';
const NEW = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const THIRD = '55555555-5555-4555-8555-555555555555';
const MIDDLE = '2c2c2c2c-2c2c-42c2-82c2-2c2c2c2c2c2c';

const derived = (sessions: readonly unknown[], extra: Record<string, unknown> = {}) => ({
  type: 'derived-from',
  v: 1,
  sessionId: NEW,
  sessions,
  ...extra,
});
const step = (id: string, via: unknown) => ({ type: 'claude_code_session', id, via });
const turn = (extra: Record<string, unknown> = {}) => ({ type: 'user', sessionId: NEW, uuid: 'u1', ...extra });
const judge = (records: readonly Record<string, unknown>[]) => judgeFollowed({ records, reported: NEW, bound: BOUND });
const no: FollowJudgement = { proved: false, why: expect.any(String) as unknown as string };
/** A file in good shape that only does not name the held conversation: the one kind of "no" the way back is asked for. */
const unnamed: FollowJudgement = { ...no, unnamed: true };

describe('the front window of a conversation file', () => {
  const bytes = (text: string) => new TextEncoder().encode(text);

  test('is the records of its complete lines: a last piece without its newline is the front of a longer record', () => {
    expect(windowRecords(bytes('{"a":1}\n{"b":2}\n{"c":'))).toEqual([{ a: 1 }, { b: 2 }]);
    expect(windowRecords(bytes('{"a":1}\n\n{"b":2}\n'))).toEqual([{ a: 1 }, { b: 2 }]);
  });

  test('holds no record yet when there is no complete line', () => {
    expect(windowRecords(bytes(''))).toEqual([]);
    expect(windowRecords(bytes('{"a":'))).toEqual([]);
  });

  test('is nothing at all when a complete line is not a JSON object', () => {
    expect(windowRecords(bytes('{"a":1}\nthis is not json\n'))).toBeUndefined();
    expect(windowRecords(bytes('[1,2]\n'))).toBeUndefined();
    expect(windowRecords(bytes('"text"\n'))).toBeUndefined();
    expect(windowRecords(bytes('null\n'))).toBeUndefined();
  });
});

describe('a lineage line (Claude 2.1.353)', () => {
  test('proves a copy, a fork and a compaction, and says no /clear stands between', () => {
    for (const via of ['branch', 'fork', 'compact'])
      expect(judge([turn(), derived([step(BOUND, via)])])).toEqual({ proved: true, cleared: false });
  });

  test('proves a /clear and says so', () => {
    expect(judge([derived([step(BOUND, 'clear')])])).toEqual({ proved: true, cleared: true });
  });

  test('is read from the held conversation’s first place on: an earlier, missed step is caught up, an older one before it is not judged', () => {
    expect(
      judge([
        derived([step(THIRD, 'background'), step(BOUND, 'clear'), step(MIDDLE, 'branch'), step(MIDDLE, 'compact')]),
      ]),
    ).toEqual({ proved: true, cleared: true });
    expect(judge([derived([step(BOUND, 'branch'), step(MIDDLE, 'branch')])])).toEqual({ proved: true, cleared: false });
  });

  test('is refused when a step after the held conversation is a background copy, an unknown way or not a word', () => {
    for (const via of ['background', 'teleport', 7, undefined, null])
      expect(judge([derived([step(BOUND, 'clear'), step(MIDDLE, via)])])).toEqual(no);
  });

  test('proves a copy and a /clear of a conversation that was resumed before: Claude lists the resume as a step of its own', () => {
    expect(judge([derived([step(BOUND, 'resume'), step(BOUND, 'compact'), step(BOUND, 'branch')])])).toEqual({
      proved: true,
      cleared: false,
    });
    expect(judge([derived([step(BOUND, 'resume'), step(BOUND, 'clear')])])).toEqual({ proved: true, cleared: true });
  });

  test('a resume opens no other door: a stranger’s, an older own conversation without the held one, a background copy after it', () => {
    expect(judge([derived([step(THIRD, 'resume')])])).toEqual(unnamed);
    expect(judge([derived([step(THIRD, 'resume'), step(THIRD, 'clear')])])).toEqual(unnamed);
    // The person's /resume onto an earlier conversation: its own file lists only itself (and what came before it).
    expect(judge([derived([step(NEW, 'resume')])])).toEqual(unnamed);
    expect(judge([derived([step(MIDDLE, 'clear'), step(NEW, 'resume')])])).toEqual(unnamed);
    expect(judge([derived([step(BOUND, 'resume'), step(BOUND, 'background')])])).toEqual(no);
  });

  test('is refused when the held conversation is not in it', () => {
    expect(judge([derived([step(THIRD, 'branch')])])).toEqual(unnamed);
    // A lineage line that lists nothing says nothing: that is no file in good shape.
    expect(judge([derived([])])).toEqual(no);
  });

  test('is refused when it is odd: another version, another conversation, no list, an entry that is no object', () => {
    expect(judge([derived([step(BOUND, 'branch')], { v: 2 })])).toEqual(no);
    expect(judge([derived([step(BOUND, 'branch')], { sessionId: THIRD })])).toEqual(no);
    expect(judge([derived('not a list' as never)])).toEqual(no);
    expect(judge([derived([null])])).toEqual(no);
    expect(judge([derived(['text'])])).toEqual(no);
    // Odd entries are never taken for "merely names another conversation".
    expect(judge([derived([step(THIRD, 7)])])).toEqual(no);
    expect(judge([derived([{ type: 'claude_code_session', id: 7, via: 'clear' }])])).toEqual(no);
    // One odd entry anywhere, before the held conversation too, and the whole line is not read.
    for (const odd of [
      { id: THIRD, via: 'clear' },
      { type: 'another_session', id: THIRD, via: 'clear' },
      { type: 'claude_code_session', id: '', via: 'clear' },
      { type: 'claude_code_session', id: THIRD, via: '' },
      { type: 'claude_code_session', id: THIRD },
    ]) {
      expect(judge([derived([odd])])).toEqual(no);
      expect(judge([derived([odd, step(BOUND, 'clear')])])).toEqual(no);
    }
  });

  test('decides alone: the FIRST lineage line, whatever marks the carried records have', () => {
    expect(judge([derived([step(BOUND, 'branch')]), derived([step(THIRD, 'branch')])])).toEqual({
      proved: true,
      cleared: false,
    });
    expect(judge([derived([step(THIRD, 'branch')]), derived([step(BOUND, 'branch')])])).toEqual(unnamed);
    expect(judge([derived([step(BOUND, 'branch')]), turn({ forkedFrom: { sessionId: THIRD } })])).toEqual({
      proved: true,
      cleared: false,
    });
  });
});

describe('an older Claude’s marks on the carried records', () => {
  const marked = (from: unknown) => turn({ forkedFrom: from === undefined ? undefined : { sessionId: from } });

  test('prove a copy when a record names the held conversation and no record names another', () => {
    expect(judge([turn(), marked(BOUND), marked(BOUND)])).toEqual({ proved: true, cleared: false });
  });

  test('refuse a copy that was carried from a third conversation, or mixes two', () => {
    expect(judge([marked(THIRD)])).toEqual(unnamed);
    expect(judge([marked(BOUND), marked(THIRD)])).toEqual(no);
  });

  test('refuse a mark that cannot be read', () => {
    for (const mark of [null, 'text', 7, {}, { sessionId: '' }, { sessionId: 7 }, { messageUuid: 'x' }])
      for (const from of [BOUND, THIRD]) expect(judge([marked(from), turn({ forkedFrom: mark })])).toEqual(no);
  });

  test('say nothing yet for records that carry no mark and no lineage: the file may still be starting', () => {
    expect(judge([turn(), turn({ uuid: 'u2' })])).toEqual({
      proved: false,
      why: expect.any(String) as unknown as string,
      pending: true,
      unnamed: true,
    });
  });
});

describe('what no file can be', () => {
  test('a file with no record to read is not there yet', () => {
    expect(judge([])).toEqual(no);
  });

  test('a file with a record of another conversation inside it', () => {
    expect(judge([derived([step(BOUND, 'branch')]), turn({ sessionId: THIRD })])).toEqual(no);
    expect(judge([marked(BOUND), turn({ sessionId: THIRD })])).toEqual(no);
  });

  test('a record with no conversation of its own is no objection', () => {
    expect(judge([{ type: 'summary', text: 'x' }, derived([step(BOUND, 'branch')])])).toEqual({
      proved: true,
      cleared: false,
    });
  });
});

function marked(from: string) {
  return turn({ forkedFrom: { sessionId: from } });
}
