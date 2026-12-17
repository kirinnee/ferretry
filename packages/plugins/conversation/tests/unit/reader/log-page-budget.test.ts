import { describe, it } from 'bun:test';
import should from 'should';
import {
  clipEvent,
  newestRecords,
  newestWithinBytes,
  recordCount,
} from '../../../daemon/reader/lib/session/log-page-budget.ts';
import type { TranscriptEvent } from '../../../daemon/reader/lib/transcript/types.ts';

/**
 * The byte budget of a log page: the newest WHOLE records whose raw bytes fit, never a split record, never an empty
 * page because one record is big.
 */

/** An event of the record at `byteOffset`, `byteLength` bytes long; `block` tells events of one record apart. */
const event = (byteOffset: number, byteLength: number, block = 0): TranscriptEvent => ({
  kind: 'message',
  harness: 'claude',
  role: 'assistant',
  text: `at ${String(byteOffset)}/${String(block)}`,
  byteOffset,
  byteLength,
  blockIndex: block,
});

const offsets = (events: readonly TranscriptEvent[]): readonly (number | undefined)[] =>
  events.map(item => item.byteOffset);

describe('newestWithinBytes', () => {
  const four = [event(0, 100), event(100, 100), event(200, 100), event(300, 100)];

  it('keeps everything when the records fit', () => {
    should(newestWithinBytes(four, 400)).equal(four);
  });

  it('keeps the newest records and stops before the one that would pass the budget', () => {
    should(offsets(newestWithinBytes(four, 250))).deepEqual([200, 300]);
    should(offsets(newestWithinBytes(four, 300))).deepEqual([100, 200, 300]);
  });

  it('keeps the newest record whole even when it alone is bigger than the budget', () => {
    should(offsets(newestWithinBytes([event(0, 50), event(50, 5_000)], 100))).deepEqual([50]);
  });

  it('never splits a record: its events are kept or dropped together', () => {
    const events = [event(0, 100, 0), event(0, 100, 1), event(100, 100, 0), event(100, 100, 1), event(100, 100, 2)];
    const kept = newestWithinBytes(events, 150);
    should(offsets(kept)).deepEqual([100, 100, 100]);
    should(offsets(newestWithinBytes(events, 200))).deepEqual([0, 0, 100, 100, 100]);
  });

  it('counts an event with no length as free, and with no offset as a record of its own', () => {
    const bare: TranscriptEvent = { kind: 'message', harness: 'claude', role: 'user', text: 'x' };
    should(newestWithinBytes([bare, bare, bare], 0)).have.length(3);
    should(newestWithinBytes([], 10)).deepEqual([]);
  });
});

describe('recordCount and newestRecords', () => {
  const events = [event(0, 10, 0), event(0, 10, 1), event(10, 10), event(20, 10, 0), event(20, 10, 1)];

  it('counts a record once however many events it holds', () => {
    should(recordCount(events)).equal(3);
    should(recordCount([])).equal(0);
    should(recordCount([{ kind: 'message', harness: 'claude', role: 'user', text: 'x' }])).equal(1);
  });

  it('keeps the newest N whole records, at least one, and everything when N is large', () => {
    should(offsets(newestRecords(events, 1))).deepEqual([20, 20]);
    should(offsets(newestRecords(events, 2))).deepEqual([10, 20, 20]);
    should(offsets(newestRecords(events, 0))).deepEqual([20, 20]);
    should(newestRecords(events, 9)).equal(events);
  });
});

describe('clipEvent', () => {
  const base = { harness: 'claude', role: 'assistant', byteOffset: 0 } as const;

  it('cuts a long message, reasoning and tool result and says how much it cut', () => {
    const message = clipEvent({ ...base, kind: 'message', text: 'a'.repeat(100) }, 10);
    should(message.clipped).be.true();
    should((message.event as { text: string }).text).equal(`${'a'.repeat(10)}\n[truncated: 90 more characters]`);
    should(clipEvent({ ...base, kind: 'reasoning', format: 'thinking', text: 'b'.repeat(100) }, 10).clipped).be.true();
    const result = clipEvent(
      { ...base, kind: 'tool-result', result: { callId: 'c', content: null, text: 'c'.repeat(100), isError: false } },
      10,
    );
    should(result.clipped).be.true();
    should(JSON.stringify(result.event)).containEql('[truncated: 90 more characters]');
  });

  it('cuts a tool call input leaf by leaf and keeps its shape', () => {
    const input = {
      path: '/tmp/x',
      content: 'd'.repeat(100),
      nested: [{ line: 'e'.repeat(100) }, 'ok', 7, null],
      short: ['a', 'b'],
      flag: true,
    };
    const call = clipEvent({ ...base, kind: 'tool-call', call: { id: 'c', name: 'Write', input } }, 20);
    should(call.clipped).be.true();
    should((call.event as { call: { input: unknown } }).call.input).deepEqual({
      path: '/tmp/x',
      content: `${'d'.repeat(20)}\n[truncated: 80 more characters]`,
      nested: [{ line: `${'e'.repeat(20)}\n[truncated: 80 more characters]` }, 'ok', 7, null],
      short: ['a', 'b'],
      flag: true,
    });
  });

  it('cuts the content of a tool result that has no text, and leaves the content of one that has text', () => {
    const bare = clipEvent(
      {
        ...base,
        kind: 'tool-result',
        result: { callId: 'c', content: [{ text: 'f'.repeat(50) }, 'g'], isError: false },
      },
      10,
    );
    should(bare.clipped).be.true();
    should(JSON.stringify(bare.event)).containEql('[truncated: 40 more characters]');
    const said = clipEvent(
      { ...base, kind: 'tool-result', result: { callId: 'c', content: 'h'.repeat(50), text: 'ok', isError: false } },
      10,
    );
    should(said.clipped).be.false();
  });

  it('leaves a short body, a tool result with no text and any other kind as it is', () => {
    const message: TranscriptEvent = { ...base, kind: 'message', text: 'short' };
    should(clipEvent(message, 10)).deepEqual({ event: message, clipped: false });
    const call: TranscriptEvent = { ...base, kind: 'tool-call', call: { id: 'c', name: 'Bash', input: { a: 1 } } };
    should(clipEvent(call, 100)).deepEqual({ event: call, clipped: false });
    const empty: TranscriptEvent = {
      ...base,
      kind: 'tool-result',
      result: { callId: 'c', content: 'x', isError: false },
    };
    should(clipEvent(empty, 1)).deepEqual({ event: empty, clipped: false });
    const short: TranscriptEvent = {
      ...base,
      kind: 'tool-result',
      result: { callId: 'c', content: 'x', text: 'ok', isError: false },
    };
    should(clipEvent(short, 10).clipped).be.false();
    const turn: TranscriptEvent = { ...base, kind: 'turn', state: 'started' } as TranscriptEvent;
    should(clipEvent(turn, 1)).deepEqual({ event: turn, clipped: false });
  });

  it('never cuts between the halves of a surrogate pair', () => {
    const text = `${'a'.repeat(9)}😀tail`;
    const clipped = clipEvent({ ...base, kind: 'message', text }, 10).event as { text: string };
    should(clipped.text.startsWith(`${'a'.repeat(9)}\n[truncated: `)).be.true();
  });
});
