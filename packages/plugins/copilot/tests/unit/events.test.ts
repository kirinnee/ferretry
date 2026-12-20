import { expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import {
  decodeEvents,
  decodeTail,
  eventEntries,
  eventSession,
  eventUsage,
  replyDraft,
} from '../../daemon/lib/events.ts';

const fixture = async () => decodeEvents(await readFile(new URL('../fixtures/events.jsonl', import.meta.url), 'utf8'));

test('pinned Copilot 1.0.121 calls keep 102 uncached input beside 15,808 cache reads', async () => {
  const events = decodeEvents(
    await readFile(new URL('../fixtures/events-1.0.121-usage.jsonl', import.meta.url), 'utf8'),
  );
  expect(eventUsage(events)).toMatchObject([
    { turn: 1, inputTokens: 15_843, outputTokens: 49, cacheReadTokens: 0 },
    { turn: 2, inputTokens: 102, outputTokens: 8, cacheReadTokens: 15_808, cacheWriteTokens: 0 },
  ]);
});

test('a resumed file reads both usage formats, skipping malformed nested records without moving earlier turns', () => {
  const data = { inputTokens: 1200, outputTokens: 50, cacheReadTokens: 900, cacheWriteTokens: 100 };
  const source = [
    wire('legacy', 'assistant.usage', data),
    ...[undefined, null, [], 'invalid', {}, { inputTokens: -1, outputTokens: 5 }, { inputTokens: 1 }].map(
      (usage, index) => wire(`bad-${index}`, 'session.usage_record', { usage }),
    ),
    wire('modern', 'session.usage_record', { usage: data }),
  ].join('\n');
  expect(eventUsage(decodeEvents(source))).toMatchObject([
    { turn: 1, inputTokens: 200, cacheReadTokens: 900, cacheWriteTokens: 100 },
    { turn: 2, inputTokens: 200, cacheReadTokens: 900, cacheWriteTokens: 100 },
  ]);
});

test('a half-written last line, a non-JSON line and a repeated id never become events', async () => {
  const events = await fixture();
  expect(events.map(event => event.id)).toEqual(['e1', 'e2', 'e3', 'e4', 'e5', 'e6', 'e7', 'e8', 'e9', 'e10']);
  expect(
    decodeEvents('{"id":"a","type":"user.message","timestamp":"2026-11-28T08:00:00Z","data":{}}\n'.repeat(2)),
  ).toHaveLength(1);
  expect(decodeEvents('{"id":"a","type":"x","timestamp":"yesterday"}\n')).toEqual([]);
});

test('messages and tool results are entries; streaming deltas, usage and start events are not', async () => {
  const entries = eventEntries(await fixture());
  expect(entries.map(entry => [entry.id, entry.role])).toEqual([
    ['e2', 'user'],
    ['e3', 'assistant'],
    ['e5', 'tool'],
    ['e7', 'assistant'],
  ]);
  expect(entries[1]).toMatchObject({ text: 'Looking.', tools: { calls: ['call_1'] } });
  expect(entries[2]).toMatchObject({
    text: 'a.txt\nb.txt',
    tools: { results: ['call_1'] },
    data: { name: 'bash', success: true },
  });
});

test('usage is one turn per well-formed assistant.usage event, numbered in order', async () => {
  const turns = eventUsage(await fixture());
  expect(turns).toMatchObject([
    {
      turn: 1,
      model: 'claude-sonnet-5.5',
      inputTokens: 300, // 1,200 sent in all, 900 of them read from the cache: ONE meaning, uncached only
      outputTokens: 40,
      cacheReadTokens: 900,
      cacheWriteTokens: 0,
    },
    { turn: 2, inputTokens: 1300, outputTokens: 20 },
  ]);
  expect(turns[1]).not.toHaveProperty('cacheReadTokens');
});

test('a reported input that includes the cache has the cache subtracted, never below zero', () => {
  const line = (id: string, data: unknown) =>
    JSON.stringify({ id, type: 'assistant.usage', timestamp: '2026-11-28T08:00:00.000Z', data });
  const turns = eventUsage(
    decodeEvents(
      [
        line('a', { inputTokens: 1000, outputTokens: 5, cacheReadTokens: 600, cacheWriteTokens: 250 }),
        line('b', { inputTokens: 100, outputTokens: 5, cacheReadTokens: 900 }),
      ].join('\n'),
    ),
  );
  expect(turns.map(turn => turn.inputTokens)).toEqual([150, 0]);
  expect(turns[0]).toMatchObject({ cacheReadTokens: 600, cacheWriteTokens: 250 });
});

test('the session folder and title come from the start and title events, the update time from the last event', async () => {
  expect(eventSession(await fixture())).toEqual({
    folder: '/work/project',
    title: 'List files',
    updatedAt: Date.parse('2026-11-28T08:00:06.100Z'),
  });
  expect(eventSession([])).toBeUndefined();
});

test('edge shapes: a string or empty tool result, a detailed result, a tool result with no call id and a session error', () => {
  const line = (id: string, type: string, data: unknown) =>
    JSON.stringify({ id, type, timestamp: '2026-11-28T08:00:00.000Z', data });
  const events = decodeEvents(
    [
      line('a', 'tool.execution_complete', { toolCallId: 'c1', result: 'plain text' }),
      line('b', 'tool.execution_complete', { toolCallId: 'c2', result: null, success: false }),
      line('c', 'tool.execution_complete', { toolCallId: 'c3', result: { detailedContent: 'detail' } }),
      line('d', 'tool.execution_complete', { result: 'no call id' }),
      line('e', 'session.error', { message: 'rate limited' }),
      line('f', 'session.error', {}),
      line('g', 'assistant.message', { toolRequests: [{ name: 'no id' }, 7] }),
    ].join('\n'),
  );
  const entries = eventEntries(events);
  expect(entries.map(entry => [entry.id, entry.text])).toEqual([
    ['a', 'plain text'],
    ['b', ''],
    ['c', 'detail'],
    ['e', undefined],
    ['f', undefined],
    ['g', ''],
  ]);
  expect(entries[1]?.data).toEqual({ success: false });
  expect(entries[3]?.data).toEqual({ error: 'rate limited' });
  expect(entries[4]?.data).toEqual({ error: 'error' });
  expect(entries[5]).not.toHaveProperty('tools');
});

const wire = (id: string, type: string, data: unknown = {}) =>
  JSON.stringify({ id, type, timestamp: '2026-11-28T08:00:00.000Z', data });
const delta = (id: string, piece: unknown) => wire(id, 'assistant.message_delta', { deltaContent: piece });
const draftOf = (lines: readonly string[], whole = true) => replyDraft(decodeEvents(lines.join('\n')), whole);

test('a draft is the delta pieces since the last block end, joined in order, named by the first delta', () => {
  expect(
    draftOf([wire('u', 'user.message', { content: 'hi' }), delta('d1', 'Two '), delta('d2', 'fi'), delta('d3', 'les')]),
  ).toEqual({
    id: 'd1',
    text: 'Two files',
  });
  // Usage and title events between deltas are not block ends.
  expect(draftOf([delta('d1', 'a'), wire('x', 'assistant.usage', {}), delta('d2', 'b')])).toEqual({
    id: 'd1',
    text: 'ab',
  });
});

test('a delta run the final message already follows is not a draft', () => {
  expect(draftOf([delta('d1', 'Tw'), wire('m', 'assistant.message', { content: 'Two.' })])).toBeUndefined();
  expect(draftOf([])).toBeUndefined();
  expect(draftOf([wire('u', 'user.message', { content: 'hi' })])).toBeUndefined();
});

test('two blocks with a tool between: only the block after the tool is the draft, with its own id', () => {
  expect(
    draftOf([
      delta('d1', 'Looking'),
      wire('s', 'tool.execution_start', { toolCallId: 'c' }),
      wire('r', 'tool.execution_complete', { toolCallId: 'c' }),
      delta('d2', 'Two '),
      delta('d3', 'files'),
    ]),
  ).toEqual({ id: 'd2', text: 'Two files' });
  // A tool start alone ends the earlier block; a session error ends it too.
  expect(draftOf([delta('d1', 'a'), wire('s', 'tool.execution_start', {})])).toBeUndefined();
  expect(draftOf([delta('d1', 'a'), wire('e', 'session.error', {}), delta('d2', 'b')])).toEqual({
    id: 'd2',
    text: 'b',
  });
});

test('empty, missing and non-text pieces add nothing and never name the draft', () => {
  expect(
    draftOf([delta('d1', ''), delta('d2', 7), wire('d3', 'assistant.message_delta', {}), delta('d4', 'ok')]),
  ).toEqual({
    id: 'd4',
    text: 'ok',
  });
  expect(draftOf([delta('d1', ''), wire('d2', 'assistant.message_delta', { deltaContent: null })])).toBeUndefined();
});

test('garbage lines and a half-written last line are skipped; the draft keeps what is whole', () => {
  expect(
    draftOf([delta('d1', 'ab'), 'not json at all', '{"id":"d2","type":"assistant.mess', delta('d3', 'cd')]),
  ).toEqual({
    id: 'd1',
    text: 'abcd',
  });
  expect(draftOf([delta('d1', 'ab'), delta('d1', 'ab')])).toEqual({ id: 'd1', text: 'ab' });
});

test('a window that starts inside the file drops its first (cut) line, and a run it cannot see the start of is no draft', () => {
  const cutLine = delta('d0', 'tail of a cut line').slice(5);
  const window = [cutLine, wire('m', 'assistant.message', { content: 'x' }), delta('d1', 'ab'), delta('d2', 'cd')].join(
    '\n',
  );
  expect(decodeTail(window, false).map(event => event.id)).toEqual(['m', 'd1', 'd2']);
  expect(decodeTail(window, true).map(event => event.id)).toEqual(['m', 'd1', 'd2']);
  expect(decodeTail(cutLine, false)).toEqual([]);
  expect(replyDraft(decodeTail(window, false), false)).toEqual({ id: 'd1', text: 'abcd' });
  // No block end inside the window: the run may have begun before it.
  const unproven = [cutLine, delta('d1', 'ab'), delta('d2', 'cd')].join('\n');
  expect(replyDraft(decodeTail(unproven, false), false)).toBeUndefined();
  expect(replyDraft(decodeTail(unproven, true), true)).toEqual({ id: 'd1', text: 'abcd' });
});
