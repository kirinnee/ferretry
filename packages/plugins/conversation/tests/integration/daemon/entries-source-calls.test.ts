import { describe, expect, test } from 'bun:test';
import type { TranscriptEntry, TranscriptReader } from '@ferretry/core-ferrets/contract';
import type { Instant } from '@ferretry/std';
import { EntriesTranscriptSource } from '../../../daemon/reader/adapters/entries-source.ts';

const at = '2026-12-10T10:00:00.000Z' as Instant;

const sourceOver = (harness: string, entries: readonly TranscriptEntry[]): EntriesTranscriptSource => {
  const reader: TranscriptReader = {
    read: async (_ferret, after, limit) =>
      entries.slice(after === undefined ? 0 : 1 + entries.findIndex(e => e.id === after), limit),
    follow: async function* () {},
    find: async (_ferret, id) => entries.find(each => each.id === id),
  };
  return new EntriesTranscriptSource(async () => ({ harness: harness as never, reader }));
};

const call = (id: string, over: Partial<TranscriptEntry>): TranscriptEntry => ({
  id,
  role: 'tool',
  at,
  tools: { calls: [`acp-${id}`] },
  ...over,
});

describe('a Ferretry harness’s tool call is a call event, named and fed as the harness recorded it', () => {
  const entries: readonly TranscriptEntry[] = [
    // named by its printed title, its input the JSON text the agent sent
    call('c1', { text: 'chart:\n show (the  sales)', data: { input: '{"q":1}', tool: 'other' } }),
    // no title: named by its own `tool` word; the input text is not JSON, so it stays text
    call('c2', { data: { input: 'not json {', tool: ' execute  (kind) ' } }),
    // no title and no `tool` word; an input that is already a value is kept as it is
    call('c3', { data: { input: { path: '/x' } } }),
    // no data at all: the name falls back to `tool`, the input to `{}`
    call('c4', {}),
    // a tool word that is not text names nothing
    call('c5', { data: { tool: 7 } }),
    // data that is an array carries no facts
    call('c6', { data: ['x'] as never }),
    // a result names the call it answers
    { id: 'r1', role: 'tool', at, text: 'done', tools: { results: ['acp-c1'] } },
  ];

  test('each call row carries its id, its name and its input', async () => {
    const read = await sourceOver('ferretry-free', entries).tail('f1', 20);
    expect(read.kind).toBe('read');
    if (read.kind !== 'read') return;
    const calls = read.events.flatMap(event => (event.kind === 'tool-call' ? [event.call] : []));
    expect(calls).toEqual([
      { id: 'acp-c1', name: 'chart: show the sales', input: { q: 1 } },
      { id: 'acp-c2', name: 'execute kind', input: 'not json {' },
      { id: 'acp-c3', name: 'tool', input: { path: '/x' } },
      { id: 'acp-c4', name: 'tool', input: {} },
      { id: 'acp-c5', name: 'tool', input: {} },
      { id: 'acp-c6', name: 'tool', input: {} },
    ]);
    const result = read.events.at(-1);
    expect(result?.kind === 'tool-result' && result.result.callId).toBe('acp-c1');
  });

  test('another harness’s tool entry is a result, whatever it says about calls', async () => {
    const read = await sourceOver('claude', entries).tail('f1', 20);
    expect(read.kind === 'read' && read.events.every(event => event.kind !== 'tool-call')).toBe(true);
  });
});
