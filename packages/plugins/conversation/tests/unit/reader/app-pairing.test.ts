import { describe, expect, test } from 'bun:test';
import type { TranscriptEntry, TranscriptReader } from '@ferretry/core-ferrets/contract';
import { transcriptEntriesFromLog } from '../../../app/chat/chat-refresh.ts';
import { EntriesTranscriptSource } from '../../../daemon/reader/adapters/entries-source.ts';
import { renderTranscript } from '../../../daemon/reader/lib/reads.ts';

/**
 * What the Ferretry harness's own `transcriptEntries` answers for two tool calls that each produced an app (call → answer → app).
 * It is the REAL producer's output, not a hand-written log; `ferretry-harness/tests/unit/daemon-lib-gaps.test.ts` pins the same
 * literal to that function, so the two cannot drift apart (a package reaches another only through its contract).
 */
const RECORDED = [
  {
    id: 's1:tool',
    at: '2026-02-01T10:00:01.000Z',
    role: 'tool',
    text: 'chart: show',
    data: { tool: 'chart__show', status: null, input: '{"series":[1,2]}' },
    tools: { calls: ['c1'] },
  },
  {
    id: 's2:tool-update',
    at: '2026-02-01T10:00:02.000Z',
    role: 'tool',
    text: 'shown',
    data: { status: 'completed' },
    tools: { results: ['c1'] },
  },
  {
    id: 's3:app',
    at: '2026-02-01T10:00:02.000Z',
    role: 'tool',
    text: 'App from chart: show',
    data: {
      app: {
        server: 'chart',
        tool: 'show',
        resourceUri: 'ui://chart/view',
        sha256: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        bytes: 4,
      },
      call: 'c1',
    },
    tools: { results: ['c1'] },
  },
  {
    id: 's4:tool',
    at: '2026-02-01T10:00:03.000Z',
    role: 'tool',
    text: 'chart: show',
    data: { tool: 'chart__show', status: null, input: '{"series":[3]}' },
    tools: { calls: ['c2'] },
  },
  {
    id: 's5:tool-update',
    at: '2026-02-01T10:00:04.000Z',
    role: 'tool',
    text: 'shown again',
    data: { status: 'completed' },
    tools: { results: ['c2'] },
  },
  {
    id: 's6:app',
    at: '2026-02-01T10:00:04.000Z',
    role: 'tool',
    text: 'App from chart: show',
    data: {
      app: {
        server: 'chart',
        tool: 'show',
        resourceUri: 'ui://chart/view',
        sha256: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        bytes: 4,
      },
      call: 'c2',
    },
    tools: { results: ['c2'] },
  },
] as unknown as readonly TranscriptEntry[];
const FIRST = RECORDED.slice(0, 3);

const logOf = async (harness: string, entries: readonly TranscriptEntry[]): Promise<string> => {
  const reader: TranscriptReader = {
    find: async () => undefined,
    follow: async function* () {},
    read: async (_ferret, after, limit) =>
      entries.slice(after === undefined ? 0 : 1 + entries.findIndex(entry => entry.id === after), limit),
  };
  const tail = await new EntriesTranscriptSource(async () => ({ harness, reader })).tail('f1', 50);
  if (tail.kind !== 'read') throw new Error(tail.kind);
  return renderTranscript(tail.events);
};

describe('an MCP App from the real harness records is paired with its own tool call', () => {
  test('the app sits on the call whose ACP id it names, with that call’s input and result', async () => {
    const log = await logOf('ferretry-free', FIRST);

    const found = transcriptEntriesFromLog(log, Date.UTC(2026, 1, 1, 12)).flatMap(entry => entry.tools ?? []);

    expect(found).toHaveLength(1);
    expect(found[0]?.use).toEqual({ input: { series: [1, 2] }, name: 'chart__show' });
    expect(found[0]?.result?.text).toBe('shown');
    expect(found[0]?.app).toMatchObject({ server: 'chart', sha256: 'a'.repeat(64), tool: 'show' });
    expect(found[0]?.orphanResult).toBeUndefined();
  });

  test('a second call to the same tool keeps its own app apart from the first', async () => {
    const log = await logOf('ferretry-strict', RECORDED);

    const found = transcriptEntriesFromLog(log, Date.UTC(2026, 1, 1, 12)).flatMap(entry => entry.tools ?? []);

    expect(found.map(call => [call.use.input, call.result?.text, call.app?.sha256.slice(0, 1)])).toEqual([
      [{ series: [1, 2] }, 'shown', 'a'],
      [{ series: [3] }, 'shown again', 'b'],
    ]);
  });

  test('another harness’s tool entries stay results: no call event, no marker', async () => {
    const log = await logOf('dsh', FIRST);

    expect(log).not.toContain('tool/tool-call');
    expect(log).not.toContain('[fy-call');
    expect(log).not.toContain('[fy-app');
  });
});

describe('a Ferretry harness call entry as an event', () => {
  const entry = (data: TranscriptEntry['data'], text?: string): TranscriptEntry =>
    ({
      at: '2026-02-01T10:00:01.000Z',
      data,
      id: 's1:tool',
      role: 'tool',
      tools: { calls: ['c1'] },
      ...(text === undefined ? {} : { text }),
    }) as unknown as TranscriptEntry;
  const callOf = async (item: TranscriptEntry): Promise<string> => logOf('ferretry-free', [item]);

  test('names the call by its tool, else by the line it printed, else “tool”', async () => {
    expect(await callOf(entry({ tool: 'chart__show', input: null }, 'title'))).toContain('tool-call: chart__show(');
    expect(await callOf(entry({ tool: '' }, 'chart: show'))).toContain('tool-call: chart: show(');
    expect(await callOf(entry(null))).toContain('tool-call: tool(');
    expect(await callOf(entry([1] as never))).toContain('tool-call: tool(');
  });

  test('reads the input back as the value it was: JSON text, an object already, or text that is not JSON', async () => {
    expect(await callOf(entry({ tool: 't', input: '{"a":1}' }))).toContain('t({"a":1})');
    expect(await callOf(entry({ tool: 't', input: { b: 2 } }))).toContain('t({"b":2})');
    expect(await callOf(entry({ tool: 't', input: 'not json' }))).toContain('t("not json")');
    expect(await callOf(entry({ tool: 't' }))).toContain('t({})');
  });
});
