import { describe, expect, test } from 'bun:test';
import {
  decodeCursor,
  encodeCursor,
  MAX_DONE,
  MAX_LOST,
  MAX_OPEN,
  MAX_SEEN,
  digestOf,
  WORST_CURSOR_CHARS,
} from '../../../tail/lib/cursor.ts';
import type { OpenCodeRow } from '../../../tail/lib/rows.ts';
import { capture, message, part, replay, translate, translator } from './support.ts';

const T = 1_797_000_000_000;
const user = (id: string, at: number, text: string) => message(id, 'user', T + at, { time: { created: T + at }, text });
const assistant = (id: string, at: number, row: number, extra: Record<string, unknown> = {}) =>
  message(id, 'assistant', T + row, { time: { created: T + at }, content: [], ...extra });
const ended = { finish: 'stop', time: { created: T + 1, completed: T + 9 } };
const text = (messageId: string, ordinal: number, at: number, words: string) =>
  part(messageId, ordinal, 'text', T + at, { type: 'text', text: words });
const tool = (messageId: string, ordinal: number, at: number, call: string, state: Record<string, unknown>) =>
  part(messageId, ordinal, 'tool', T + at, { type: 'tool', id: call, name: 'read', state, time: { created: T } }, call);

const FIXTURES = [
  'streamed-answer',
  'tool-turn',
  'tool-error',
  'cut-off-retries',
  'permission-rejected',
  'message-mid-turn',
] as const;

const shape = (records: readonly { recordId: string; kind: string; text?: string }[]) =>
  records.map(record => `${record.recordId}|${record.kind}|${record.text ?? ''}`).sort();

describe('rows captured from OpenCode 2.4.5 (a fake model, invented words)', () => {
  for (const name of FIXTURES) {
    test(`${name}: the same records whether it is polled at every change, every third, or once at the end`, () => {
      const every = shape(replay(capture(name), 1).records);
      expect(every.length).toBeGreaterThan(1);
      expect(shape(replay(capture(name), 3).records)).toEqual(every);
      expect(shape(replay(capture(name), 10_000).records)).toEqual(every);
    });

    test(`${name}: every record id is written once and the cursor stays small`, () => {
      const run = replay(capture(name), 1);
      const ids = run.records.map(record => record.recordId);
      expect(new Set(ids).size).toBe(ids.length);
      for (const cursor of run.cursors) expect(cursor.length).toBeLessThan(12_000);
    });
  }

  test('a streamed answer is one record with the whole text, written when its stream ended, and no partial', () => {
    const run = replay(capture('streamed-answer'), 1);
    expect(run.records.map(record => [record.kind, record.text])).toEqual([
      ['user', '[S1] go'],
      ['assistant-text', expect.stringContaining('Hello from the invented')],
    ]);
    expect(run.registers.some(op => op.register === 'partial')).toBe(false);
  });

  test('a tool turn gives the call, then its result, and the words around them', () => {
    const run = replay(capture('tool-turn'), 1);
    expect(run.records.map(record => record.kind)).toEqual([
      'user',
      'tool-call',
      'assistant-text',
      'tool-result',
      'assistant-text',
    ]);
    const call = run.records.find(record => record.kind === 'tool-call');
    expect(call?.recordId).toBe('call_demo_S2:call');
    expect(call?.tool).toEqual({ name: 'read', id: 'call_demo_S2' });
    expect(call?.text).toBe('{"path":"/demo/demo.txt"}');
    expect(run.records.find(record => record.kind === 'tool-result')?.text).toContain('invented words only');
  });

  test('a tool that failed gives its error’s words as the result, and the turn goes on', () => {
    const run = replay(capture('tool-error'), 1);
    expect(run.records.find(record => record.kind === 'tool-result')?.text).toBe(
      'File not found: /demo/missing-file.txt',
    );
    expect(run.records.at(-1)?.kind).toBe('assistant-text');
  });

  test('a refused permission (a headless run) is a tool result with the refusal, and no question is raised', () => {
    const run = replay(capture('permission-rejected'), 1);
    expect(run.records.find(record => record.kind === 'tool-result')?.text).toContain('rejected');
    expect(run.registers.some(op => op.register === 'approvals')).toBe(false);
  });

  test('nine retries of a cut-off answer give no error record: only the words each try showed, once each', () => {
    const run = replay(capture('cut-off-retries'), 1);
    expect(new Set(run.records.map(record => record.kind))).toEqual(new Set(['user', 'assistant-text']));
    expect(run.outputs.every(out => out.gaps.length === 0)).toBe(true);
    // A retried try repeats the same words: every try is its own message, so each is written once (the Tail shows them as they came).
    expect(run.records.filter(record => record.kind === 'assistant-text').length).toBeGreaterThanOrEqual(10);
  });

  test('a message sent while it works: the aborted row gives its words once, however often it is rewritten after', () => {
    const run = replay(capture('message-mid-turn'), 1);
    const aborted = run.records.filter(record => record.recordId === 'msg_demo030:0');
    expect(aborted).toHaveLength(1);
    expect(run.proofs.map(proof => proof.key)).toEqual(['msg_demo029', 'msg_demo031']);
  });
});

describe('a part that becomes final through its ROW, without its own time moving', () => {
  const base = [user('u', 1, 'go'), assistant('a', 2, 2)];

  test('the words of a reply are written when its row ends, though the text part was not touched again', () => {
    const rows = [
      ...base,
      text('a', 0, 3, 'The whole reply.'),
      // The session row moves on (it does at every change), so the time read from is past the part's own.
      {
        table: 'session',
        timeBusy: T + 2,
        timeIdle: null,
        idleOutcome: null,
        timeUpdated: T + 4,
      } satisfies OpenCodeRow,
      // The row ends later; the part keeps its older time. A read from the newest time alone never sees the part again.
      assistant('a', 2, 5, ended),
    ];
    const run = replay(rows, 1);
    expect(run.records.map(record => record.recordId)).toEqual(['u', 'a:0']);
  });

  test('while the row is open and nothing follows the text, the text is not written yet, and the message is kept open', () => {
    const out = translate([...base, text('a', 0, 3, 'Words so far.')]);
    expect(out.records.map(record => record.recordId)).toEqual(['u']);
    expect(decodeCursor(out.cursor)?.open).toEqual(['a']);
  });

  test('an empty text part is never written, and a later part writes the words before it', () => {
    expect(translate([...base, text('a', 0, 3, '')]).records.map(record => record.recordId)).toEqual(['u']);
    const rows = [
      ...base,
      text('a', 0, 3, 'Before the call.'),
      tool('a', 1, 4, 'c1', { status: 'streaming', input: '' }),
    ];
    expect(translate(rows).records.map(record => record.recordId)).toEqual(['u', 'a:0']);
  });

  test('an ended message is no longer open', () => {
    const out = translate([...base, assistant('a', 2, 6, ended), text('a', 0, 5, 'Done.')]);
    expect(decodeCursor(out.cursor)?.open).toEqual([]);
  });
});

describe('tool parts', () => {
  const rows = (state: Record<string, unknown>) => [assistant('a', 1, 2), tool('a', 0, 3, 'c1', state)];

  test('while it streams, nothing; at running, the call with its input; at completed, the result and no second call', () => {
    expect(translate(rows({ status: 'streaming', input: '{"pa' })).records).toEqual([]);
    const running = translate(rows({ status: 'running', input: { path: '/x' } }));
    expect(running.records.map(record => [record.recordId, record.text])).toEqual([['c1:call', '{"path":"/x"}']]);
    const finished = translate(
      [
        assistant('a', 1, 4),
        tool('a', 0, 5, 'c1', { status: 'completed', input: { path: '/x' }, content: [{ type: 'text', text: 'ok' }] }),
      ],
      running.cursor,
    );
    expect(finished.records.map(record => [record.recordId, record.text])).toEqual([['c1:result', 'ok']]);
  });

  test('a result written as a plain output string, and an error with no message, give words and an empty text', () => {
    expect(translate(rows({ status: 'completed', input: {}, output: 'plain' })).records.at(-1)?.text).toBe('plain');
    expect(translate(rows({ status: 'completed', input: {} })).records.at(-1)?.text).toBe('');
    expect(translate(rows({ status: 'error', input: {}, error: { type: 'x' } })).records.at(-1)?.text).toBe('');
  });

  test('a call with no input has no text, and a tool part with no call id is counted, not guessed', () => {
    expect(translate(rows({ status: 'running' })).records[0]?.text).toBeUndefined();
    const noId = translate([
      assistant('a', 1, 2),
      part('a', 0, 'tool', T + 3, { type: 'tool', state: { status: 'running' } }),
    ]);
    expect(noId.records).toEqual([]);
    expect(decodeCursor(noId.cursor)?.skipped).toBe(1);
  });
});

describe('what is never read', () => {
  test('reasoning, an assistant row’s content, a tool’s metadata and an idle row’s error reach no record, register, proof or gap', () => {
    const words = 'PRIVATE-WORDS';
    const out = translate([
      user('u', 1, 'go'),
      assistant('a', 1, 2, { ...ended, content: [{ type: 'text', text: words }], error: { message: words } }),
      part('a', 0, 'reasoning', T + 3, { type: 'reasoning', text: words }),
      text('a', 1, 4, 'Public reply.'),
      tool('a', 2, 5, 'c1', { status: 'completed', input: {}, content: [], metadata: { note: words } }),
      message('i', 'idle', T + 6, { time: { created: T + 6 }, outcome: 'failed', error: { message: words } }),
    ]);
    expect(JSON.stringify(out)).not.toContain(words);
    expect(out.records.map(record => record.recordId)).toEqual(['u', 'a:1', 'c1:call', 'c1:result']);
  });
});

describe('what cannot be read is counted, never an error', () => {
  test('an unknown message type, an unknown part type and data of the wrong shape are each counted once', () => {
    const out = translate([
      message('x', 'summary', T + 1, {}),
      message('a', 'assistant', T + 2, 'not an object'),
      message('u', 'user', T + 3, { nope: true }),
      assistant('b', 4, 4),
      part('b', 0, 'snapshot', T + 5, { type: 'snapshot' }),
      part('b', 1, 'text', T + 6, { type: 'text' }),
    ]);
    expect(out.records).toEqual([]);
    expect(decodeCursor(out.cursor)?.skipped).toBe(5);
  });

  test('a row read again is not counted again', () => {
    const rows = [assistant('b', 4, 4), part('b', 0, 'snapshot', T + 5, { type: 'snapshot' })];
    const first = translate(rows);
    const second = translate(rows, first.cursor);
    expect(decodeCursor(second.cursor)?.skipped).toBe(1);
  });
});

describe('the turn and the usage', () => {
  const session = (busy: number | null, idle: number | null, at: number) =>
    ({
      table: 'session',
      timeBusy: busy,
      timeIdle: idle,
      idleOutcome: idle === null ? null : 'succeeded',
      timeUpdated: T + at,
    }) as const;

  test('at work from time_busy, idle once time_idle catches up, and a state already sent is not sent again', () => {
    const a = translate([session(null, null, 1)]);
    expect(a.registers).toEqual([]);
    const b = translate([session(T + 2, null, 3)], a.cursor);
    expect(b.registers).toMatchObject([{ register: 'turn', value: { state: 'working', turnId: String(T + 2) } }]);
    const c = translate([session(T + 2, null, 4)], b.cursor);
    expect(c.registers).toEqual([]);
    const d = translate([session(T + 2, T + 6, 7)], c.cursor);
    expect(d.registers).toMatchObject([{ register: 'turn', value: { state: 'idle' } }]);
    const e = translate([session(T + 8, T + 6, 9)], d.cursor);
    expect(e.registers).toMatchObject([{ register: 'turn', value: { state: 'working', turnId: String(T + 8) } }]);
  });

  test('a finished assistant message with tokens reports usage once', () => {
    const rows = [assistant('a', 1, 2, { ...ended, tokens: { input: 11, output: 7 } })];
    const first = translate(rows);
    expect(first.registers).toMatchObject([{ register: 'usage', value: { inputTokens: 11, outputTokens: 7 } }]);
    expect(translate(rows, first.cursor).registers).toEqual([]);
  });
});

describe('reading again, and the cursor’s bounds', () => {
  test('the same rows read again at the same time give nothing, and the user’s proof is given once', () => {
    const rows = [user('u', 1, 'hello')];
    const first = translate(rows);
    expect(first.proofs).toEqual([{ key: 'u', recordId: 'u', via: 'transcript' }]);
    const second = translate(rows, first.cursor);
    expect([second.records, second.proofs]).toEqual([[], []]);
  });

  test('many rows in one millisecond: the cursor stays bounded, and nothing is lost or written twice', () => {
    const rows = Array.from({ length: 100 }, (_, index) => user(`u${String(index).padStart(3, '0')}`, 1, `w${index}`));
    const first = translate(rows.map(row => ({ ...row, timeUpdated: T + 1 })));
    expect(first.records).toHaveLength(100);
    const held = decodeCursor(first.cursor);
    expect(held?.seen.length).toBe(MAX_SEEN);
    expect(held?.done.length).toBeLessThanOrEqual(MAX_DONE);
    const again = translate(
      rows.map(row => ({ ...row, timeUpdated: T + 1 })),
      first.cursor,
    );
    expect(again.records).toEqual([]);
  });

  test('a cursor this reader did not write starts afresh, and the cursor never holds words', () => {
    expect(translate([user('u', 1, 'Secret words here')], 'not a cursor').records).toHaveLength(1);
    expect(translate([user('u', 1, 'Secret words here')], '{"v":2}').records).toHaveLength(1);
    expect(translate([user('u', 1, 'Secret words here')]).cursor).not.toContain('Secret');
  });

  test('a transcript or a pane look gives nothing and leaves the cursor as it was', () => {
    const bytes = new Uint8Array();
    expect(
      translator.translate({ input: { source: 'transcript', bytes, from: 0, file: '/x' }, cursor: 'c' }),
    ).toMatchObject({
      records: [],
      cursor: 'c',
      consumed: 0,
    });
    expect(
      translator.translate({ input: { source: 'pane', look: 'x', at: '2026-12-20T09:00:00.000Z' as never } }),
    ).toMatchObject({
      cursor: '',
      consumed: 0,
    });
  });

  test('it names itself and counts the rows it consumed', () => {
    expect(translator.harness).toBe('opencode');
    expect(translate([user('u', 1, 'a'), user('v', 2, 'b')]).consumed).toBe(2);
  });
});

describe('a part whose message row did not come', () => {
  test('its message ended earlier, so a tool result that lands now is written, in the order of its own time', () => {
    const out = translate([
      tool('old', 0, 7, 'c9', { status: 'completed', input: {}, output: 'late' }),
      tool('older', 0, 5, 'c8', { status: 'completed', input: {}, output: 'earlier' }),
    ]);
    expect(out.records.map(record => record.recordId)).toEqual(['c8:call', 'c8:result', 'c9:call', 'c9:result']);
  });
});

describe('a cursor stays within what the runtime keeps (round 7: the OpenCode shape that stalled)', () => {
  // 400 characters each, every one JSON-escaped to six when saved: eight of them weigh far more than the runtime's 16 KiB cursor.
  const heavy = (n: number): string => `${n}`.padEnd(400, '\u0001');
  const LIMIT = 16 * 1024;

  test('eight user rows and one part with 400-character keys: every row is delivered, the cursor fits, and the scan goes on', () => {
    const rows: OpenCodeRow[] = [
      ...Array.from({ length: 8 }, (_, n) => user(heavy(n), n + 1, `hello ${n}`)),
      text(heavy(100), 0, 9, 'a part'),
    ];
    const out = translate(rows);
    expect(out.cursor.length).toBeLessThanOrEqual(LIMIT);
    expect(out.records.map(record => record.recordId).slice(0, 8)).toEqual(
      Array.from({ length: 8 }, (_, n) => heavy(n)),
    );
    expect(out.gaps).toEqual([]);
    // The position is never dropped: the next read goes on from the newest time.
    expect(decodeCursor(out.cursor)?.mark).toBe(T + 9);
  });

  test('the same rows read again write no second record: their digests are kept, whatever the ids weigh', () => {
    const rows: OpenCodeRow[] = Array.from({ length: 8 }, (_, n) => user(heavy(n), n + 1, `hello ${n}`));
    const first = translate(rows);
    expect(first.proofs).toHaveLength(8);
    const again = translate(rows, first.cursor);
    expect(again.records).toEqual([]);
    expect(again.cursor.length).toBeLessThanOrEqual(LIMIT);
  });

  test('open messages whose ids are not plain are given up: ONE gap, the digests are kept, and the cursor is small', () => {
    const rows: OpenCodeRow[] = Array.from({ length: 16 }, (_, n) => assistant(heavy(n), n + 1, n + 1));
    const out = translate(rows);
    expect(out.cursor.length).toBeLessThanOrEqual(LIMIT);
    expect(out.gaps).toEqual([{ reason: 'too-large' }]);
    const held = decodeCursor(out.cursor);
    expect(held?.open).toEqual([]);
    expect(held?.lost).toHaveLength(16);
  });

  test('a cursor that fits is left whole (nothing is dropped, no gap)', () => {
    const out = translate([user('u1', 1, 'a'), user('u2', 2, 'b')]);
    expect(decodeCursor(out.cursor)?.done).toHaveLength(2);
    expect(out.gaps).toEqual([]);
  });
});

describe('round 5 of PR 4052 (train 17): a fixed-size cursor, no floor, no repeated gap', () => {
  const LIMIT = 16 * 1024;
  // 400 characters of printable ASCII that need no escaping: a PLAIN id.
  const plain = (n: number): string => `${n}`.padEnd(400, 'x');
  // 400 characters that JSON escapes to six each: an id the cursor cannot keep by name.
  const heavy = (n: number): string => `${n}`.padEnd(400, '\u0001');

  /** Polls the SAME snapshot (every row, as the host's overlap does) `times` times, feeding each cursor into the next poll. */
  function pollAgain(rows: readonly OpenCodeRow[], times: number) {
    let cursor: string | undefined;
    const gaps: number[] = [];
    const cursors: string[] = [];
    for (let poll = 0; poll < times; poll += 1) {
      const out = translate(rows, cursor);
      gaps.push(out.gaps.length);
      cursor = out.cursor;
      cursors.push(out.cursor);
    }
    return { gaps, cursors };
  }

  test('a distinct user row first read after eviction at the SAME millisecond keeps its send proof', () => {
    const rows = Array.from({ length: 8 }, (_, n) => user(heavy(n), 1, `hello ${n}`));
    const first = translate(rows);
    expect(first.proofs).toHaveLength(8);
    const late = user('late', 1, 'a later user row at the same millisecond');
    const out = translate([...rows, late], first.cursor);
    expect(out.records.map(record => record.recordId)).toContain('late');
    expect(out.proofs).toContainEqual({ key: 'late', recordId: 'late', via: 'transcript' });
  });

  test('16 open messages with 400-character ids, an unchanged snapshot polled again: no new gap after the first look', () => {
    const rows = Array.from({ length: 16 }, (_, n) => assistant(heavy(n), n + 1, n + 1));
    const { gaps, cursors } = pollAgain(rows, 5);
    expect(gaps.slice(1)).toEqual([0, 0, 0, 0]);
    for (const cursor of cursors) expect(cursor.length).toBeLessThanOrEqual(LIMIT);
  });

  test('16 open messages with PLAIN 400-character ids are all kept: no gap at all, over five polls', () => {
    const rows = Array.from({ length: 16 }, (_, n) => assistant(plain(n), n + 1, n + 1));
    const { gaps, cursors } = pollAgain(rows, 5);
    expect(gaps).toEqual([0, 0, 0, 0, 0]);
    for (const cursor of cursors) expect(cursor.length).toBeLessThanOrEqual(LIMIT);
    expect(decodeCursor(cursors[4])?.open).toEqual(rows.map(row => (row as { id: string }).id));
  });

  test('a 17th open message gives up the oldest: exactly one gap over five polls', () => {
    const rows = Array.from({ length: 17 }, (_, n) => assistant(plain(n), n + 1, n + 1));
    const { gaps } = pollAgain(rows, 5);
    expect(gaps).toEqual([1, 0, 0, 0, 0]);
  });
});

describe('the size of the cursor is fixed by its shape (train 17)', () => {
  const digest = (n: number): string => digestOf(`entry ${n}`);
  const plain400 = (n: number): string => `${n}`.padEnd(400, '~');
  const MAX_NUMBER = Number.MAX_SAFE_INTEGER;

  test('a digest is 96 bits as 16 base64url characters, and equal texts have equal digests', () => {
    expect(digest(1)).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(digest(1)).toBe(digest(1));
    expect(digest(1)).not.toBe(digest(2));
  });

  test('the worst case (every list full, 400-character plain ids, every number at its maximum) encodes to at most 12,668 and 16,384', () => {
    const worst = encodeCursor({
      mark: MAX_NUMBER,
      seen: Array.from({ length: MAX_SEEN }, (_, n) => digest(n)),
      open: Array.from({ length: MAX_OPEN }, (_, n) => plain400(n)),
      done: Array.from({ length: MAX_DONE }, (_, n) => digest(1_000 + n)),
      lost: Array.from({ length: MAX_LOST }, (_, n) => digest(2_000 + n)),
      usageAt: MAX_NUMBER,
      sessionAt: MAX_NUMBER,
      turn: MAX_NUMBER,
      skipped: MAX_NUMBER,
    });
    expect(WORST_CURSOR_CHARS).toBe(12_668);
    expect(worst.length).toBeLessThanOrEqual(WORST_CURSOR_CHARS);
    expect(worst.length).toBeLessThanOrEqual(16 * 1024);
    // All ASCII: characters are bytes.
    expect(new TextEncoder().encode(worst).length).toBe(worst.length);
    expect(decodeCursor(worst)?.open).toHaveLength(MAX_OPEN);
  });

  test('a cursor that carries an id the decoder would have to escape, or a list over its count, is not one this reader wrote', () => {
    const base = { v: 2, m: 1, s: [], o: [], d: [], x: [], k: 0 };
    expect(decodeCursor(JSON.stringify({ ...base, o: ['a"b'] }))).toBeUndefined();
    expect(decodeCursor(JSON.stringify({ ...base, o: ['a\\b'] }))).toBeUndefined();
    expect(decodeCursor(JSON.stringify({ ...base, o: ['x'.repeat(401)] }))).toBeUndefined();
    expect(decodeCursor(JSON.stringify({ ...base, o: Array.from({ length: 17 }, (_, n) => `m${n}`) }))).toBeUndefined();
    expect(
      decodeCursor(JSON.stringify({ ...base, x: Array.from({ length: 129 }, (_, n) => digest(n)) })),
    ).toBeUndefined();
    expect(decodeCursor(JSON.stringify({ ...base, o: ['plain id'] }))?.open).toEqual(['plain id']);
  });

  test('many rows, every list at its bound over many looks: the cursor never grows past the worst case', () => {
    let cursor: string | undefined;
    for (let look = 0; look < 40; look += 1) {
      const rows = [
        ...Array.from({ length: 20 }, (_, n) => user(`${look}-${n}`.padEnd(400, 'u'), look + 1, `w${n}`)),
        ...Array.from({ length: 5 }, (_, n) => assistant(`open-${look}-${n}`.padEnd(400, 'a'), look + 1, look + 1)),
      ];
      const out = translate(rows, cursor);
      cursor = out.cursor;
      expect(cursor.length).toBeLessThanOrEqual(WORST_CURSOR_CHARS);
    }
    const held = decodeCursor(cursor);
    expect(held?.open).toHaveLength(MAX_OPEN);
    expect(held?.done).toHaveLength(MAX_DONE);
  });

  test('a message given up is not reopened by its row read again, and its row that has ended is still read', () => {
    const rows = [assistant('gone ', 1, 1)];
    const odd = (row: OpenCodeRow): OpenCodeRow => ({ ...row, id: 'bad"id' }) as OpenCodeRow;
    const first = translate([odd(rows[0] as OpenCodeRow)]);
    expect(first.gaps).toEqual([{ reason: 'too-large' }]);
    const again = translate([odd(rows[0] as OpenCodeRow)], first.cursor);
    expect(again.gaps).toEqual([]);
    expect(decodeCursor(again.cursor)?.open).toEqual([]);
    // Its end still comes through: the parts of an ended message are final.
    const ending = [
      { ...message('bad"id', 'assistant', T + 5, { time: { created: T + 1 }, content: [], ...ended }) },
      text('bad"id', 0, 4, 'the answer'),
    ] as OpenCodeRow[];
    const done = translate(ending, again.cursor);
    expect(done.records.map(record => record.text)).toEqual(['the answer']);
    expect(done.gaps).toEqual([]);
  });

  test('a proof is given for every user record the translator writes, with no floor to check', () => {
    const out = translate([user('p1', 1, 'a'), user('p2', 1, 'b')]);
    expect(out.proofs.map(proof => proof.recordId)).toEqual(['p1', 'p2']);
  });
});
