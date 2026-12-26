import { describe, expect, test } from 'bun:test';
import { RECORD_TEXT_MAX_BYTES, capRecordText, createTailReader, type TailInput } from '../../../contract/index.ts';

/**
 * The reading rules over a ferret's Tail records: the same rules the phone's fallback runs over chat rows, with a record as the
 * unit. A line is `recordId#index`; a cursor that joins mid-turn reads the rest of that turn in silence; a result's body is never read.
 */

const closed = (text: string): readonly string[] =>
  Array.from(text.matchAll(/<voice>([^<]*)<\/voice>/gu), m => m[1] ?? '');
const user = (recordId = 'u1'): TailInput => ({ recordId, kind: 'user', text: 'check the build' });
const said = (text: string, recordId = 'a1'): TailInput => ({ recordId, kind: 'assistant-text', text });
const call = (recordId = 't1'): TailInput => ({ recordId, kind: 'tool-call', text: 'ls' });
const result = (recordId = 'r1'): TailInput => ({ recordId, kind: 'tool-result', text: '<voice>SECRET BODY.</voice>' });
const turn = (text: 'start' | 'end', recordId = 'x1'): TailInput => ({ recordId, kind: 'turn', text });

describe('the reader over tail records', () => {
  test('a turn that began on this cursor is spoken: first line first, later lines as lines, a grown record only adds its new lines', () => {
    const reader = createTailReader(closed);
    expect(reader.record(user()).lines).toEqual([]);
    expect(reader.record(said('<voice>On it.</voice>')).lines).toEqual([{ id: 'a1#0', text: 'On it.', kind: 'first' }]);
    // The same record grown: only the new line comes out.
    expect(reader.record(said('<voice>On it.</voice> ran. <voice>Almost.</voice>')).lines).toEqual([
      { id: 'a1#1', text: 'Almost.', kind: 'line' },
    ]);
    // The same text again says nothing more (a second reader of the same record never doubles a line).
    expect(reader.record(said('<voice>On it.</voice> ran. <voice>Almost.</voice>')).lines).toEqual([]);
  });

  test('a line still being written is not said until it closes', () => {
    const reader = createTailReader(closed);
    reader.record(turn('start'));
    expect(reader.record(said('<voice>Half a sen')).lines).toEqual([]);
    expect(reader.record(said('<voice>Half a sentence.</voice>')).lines.map(line => line.text)).toEqual([
      'Half a sentence.',
    ]);
  });

  test('a cursor that joins in the middle of a turn says nothing of it: no line is said twice, the rest stays text', () => {
    const reader = createTailReader(closed);
    // The first thing seen is a grown record whose first lines were said before this cursor existed.
    expect(reader.record(said('<voice>One.</voice> <voice>Two.</voice>')).lines).toEqual([]);
    expect(reader.record(said('<voice>One.</voice> <voice>Two.</voice> <voice>Three.</voice>')).lines).toEqual([]);
    // Its end says nothing either (this cursor never saw the turn begin).
    expect(reader.record(turn('end')).reading).toBeUndefined();
    // The next turn that begins in front of it is spoken.
    reader.record(user('u2'));
    expect(reader.record(said('<voice>Fresh.</voice>', 'a2')).lines.map(line => line.text)).toEqual(['Fresh.']);
  });

  test('a tool-result record is ignored altogether: its body is never read, not even when it holds the tag', () => {
    const reader = createTailReader(closed);
    reader.record(user());
    expect(reader.record(result()).lines).toEqual([]);
    expect(reader.record(turn('end')).reading).toBe('');
  });

  test('a tool call after a line marks it progress, once', () => {
    const reader = createTailReader(closed);
    reader.record(user());
    reader.record(said('<voice>Looking.</voice>'));
    expect(reader.record(call()).progress).toEqual(['a1#0']);
    expect(reader.record(call('t2')).progress).toEqual([]);
    // The result that follows the work is not progress.
    expect(reader.record(said('<voice>All green.</voice>', 'a2')).progress).toEqual([]);
  });

  test('an untagged reply says nothing at the end of the turn: voice mode speaks only a <voice> block (review 4015, round 1)', () => {
    const reader = createTailReader(closed);
    reader.record(user());
    reader.record(said('Everything passed.', 'a1'));
    expect(reader.record(turn('end')).reading).toBe('');
    // The turn is over: a second end says nothing more.
    expect(reader.record(turn('end', 'x2')).reading).toBeUndefined();
  });

  test('a tagged reply is read at the end only for the lines not said live; none left is the empty reading', () => {
    const reader = createTailReader(closed);
    reader.record(user());
    const first = reader.record(said('<voice>On it.</voice> <voice>Done.</voice>'));
    // Only the first line was handed to the voice: the second was refused, so it is owed at the end.
    reader.accepted(first.lines[0]?.id ?? '');
    expect(reader.record(turn('end')).reading).toBe('<voice>Done.</voice>');

    const all = createTailReader(closed);
    all.record(user());
    for (const line of all.record(said('<voice>On it.</voice>')).lines) all.accepted(line.id);
    expect(all.record(turn('end')).reading).toBe('');
  });

  test('the end-of-turn reading is the reply after the last tool call, not the narration before it', () => {
    const reader = createTailReader(closed);
    reader.record(user());
    reader.record(said('<voice>Let me look.</voice>', 'a1'));
    reader.record(call());
    reader.record(said('<voice>It is fine.</voice>', 'a2'));
    expect(reader.record(turn('end')).reading).toBe('<voice>It is fine.</voice>');
  });

  test('a turn-start record begins a turn like a person message, and a reset forgets all and waits for the next turn', () => {
    const reader = createTailReader(closed);
    reader.record(turn('start'));
    expect(reader.record(said('<voice>Hi.</voice>')).lines).toHaveLength(1);
    reader.reset();
    expect(reader.record(said('<voice>Old.</voice> <voice>Older.</voice>', 'a9')).lines).toEqual([]);
    reader.record(turn('start', 'x2'));
    expect(reader.record(said('<voice>New.</voice>', 'a10')).lines.map(line => line.text)).toEqual(['New.']);
  });

  test('the first closed line of a NEWER message says `newer`; the person’s next message says `newTurn`; blocks of one message say neither', () => {
    const reader = createTailReader(closed);
    reader.record(user());
    expect(reader.record(said('<voice>One.</voice>', 'a1')).newer).toBeUndefined();
    const same = reader.record(said('<voice>One.</voice> <voice>Two.</voice>', 'a1'));
    expect(same.lines.map(line => line.text)).toEqual(['Two.']);
    expect(same.newer).toBeUndefined();
    // A message with no voice line stops nothing; the next one that has a line is newer.
    expect(reader.record(said('Plain words only.', 'a2')).newer).toBeUndefined();
    const newer = reader.record(said('<voice>Found it.</voice>', 'a3'));
    expect(newer.newer).toBe(true);
    expect(newer.lines.map(line => line.text)).toEqual(['Found it.']);
    const next = reader.record(user('u2'));
    expect(next.newTurn).toBe(true);
  });

  test('only the `end` label ends a turn: any other turn label (interrupted, aborted, ...) reads nothing', () => {
    const reader = createTailReader(closed);
    reader.record(user());
    reader.record(said('<voice>Tagged reply.</voice>'));
    for (const text of ['aborted', 'interrupted', 'error', '', 'START'])
      expect(reader.record({ recordId: 'x9', kind: 'turn', text }).reading).toBeUndefined();
    // No label at all is no end either, and the real end still reads the reply once.
    expect(reader.record({ recordId: 'x9', kind: 'turn' }).reading).toBeUndefined();
    expect(reader.record(turn('end')).reading).toBe('<voice>Tagged reply.</voice>');
  });

  test('a record without text, and a very long history, are handled', () => {
    const reader = createTailReader(closed);
    reader.record(user());
    expect(reader.record({ recordId: 'a1', kind: 'assistant-text' }).lines).toEqual([]);
    for (let n = 0; n < 300; n += 1) reader.record(call(`t${String(n)}`));
    expect(reader.record(said('<voice>Still works.</voice>', 'z')).lines).toHaveLength(1);
  });
});

describe('a record that is too long', () => {
  test('multi-byte text is cut on the byte limit from the head alone, and a text of exactly the limit is whole', () => {
    const exact = 'a'.repeat(RECORD_TEXT_MAX_BYTES);
    expect(capRecordText(exact)).toBe(exact);
    const wide = 'é'.repeat(RECORD_TEXT_MAX_BYTES);
    const cut = capRecordText(wide);
    expect(new TextEncoder().encode(cut).byteLength).toBeLessThanOrEqual(RECORD_TEXT_MAX_BYTES);
    expect(cut.length).toBe(RECORD_TEXT_MAX_BYTES / 2);
    const mixed = 'é'.repeat(RECORD_TEXT_MAX_BYTES / 2 + 1);
    expect(capRecordText(mixed)).toBe(mixed.slice(0, RECORD_TEXT_MAX_BYTES / 2));
  });

  test('text within the limit is whole; over it is cut at the end of a sentence, never past the limit', () => {
    expect(capRecordText('Short.')).toBe('Short.');
    const sentence = 'This is one sentence of words. ';
    const long = sentence.repeat(Math.ceil((RECORD_TEXT_MAX_BYTES * 2) / sentence.length));
    const cut = capRecordText(long);
    expect(new TextEncoder().encode(cut).byteLength).toBeLessThanOrEqual(RECORD_TEXT_MAX_BYTES);
    expect(cut.endsWith('sentence of words.')).toBe(true);
    expect(capRecordText(5 as unknown as string)).toBe('');
  });

  test('without any sentence end it is cut at the byte limit, and a character cut in half is dropped', () => {
    const words = 'word '.repeat(5_000);
    expect(new TextEncoder().encode(capRecordText(words)).byteLength).toBeLessThanOrEqual(RECORD_TEXT_MAX_BYTES);
    const wide = 'é'.repeat(RECORD_TEXT_MAX_BYTES);
    const cut = capRecordText(wide);
    expect(cut).not.toContain('�');
    expect(new TextEncoder().encode(cut).byteLength).toBeLessThanOrEqual(RECORD_TEXT_MAX_BYTES);
    // Long in characters but within the limit in bytes? Not possible for one-byte characters: 3 bytes cover any unit.
    expect(capRecordText('a'.repeat(RECORD_TEXT_MAX_BYTES))).toBe('a'.repeat(RECORD_TEXT_MAX_BYTES));
  });

  test('a cut that leaves a voice line open says nothing of that line; the lines before it are still said', () => {
    const reader = createTailReader(closed);
    reader.record(user());
    const text = `<voice>Kept.</voice> ${'filler words. '.repeat(1_400)}<voice>Never closed`;
    expect(reader.record(said(text)).lines.map(line => line.text)).toEqual(['Kept.']);
  });

  test('an error record is never read aloud, never part of the reply, and does not end or start a turn', () => {
    const reader = createTailReader(closed);
    const seen = [reader.record(user())];
    seen.push(reader.record({ recordId: 'e1', kind: 'error', text: '<voice>BOOM.</voice>' }));
    seen.push(reader.record(said('<voice>Back.</voice>')));
    seen.push(reader.record(turn('end')));
    expect(seen[1]?.lines).toEqual([]);
    expect(JSON.stringify(seen)).not.toContain('BOOM');
    expect(seen[2]?.lines.map(line => line.text)).toEqual(['Back.']);
  });
});
