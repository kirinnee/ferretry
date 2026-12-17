import { expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { decodeEvents, eventEntries, eventSession, eventUsage } from '../../daemon/lib/events.ts';

const fixture = async () => decodeEvents(await readFile(new URL('../fixtures/events.jsonl', import.meta.url), 'utf8'));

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
