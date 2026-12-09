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
    expect(found[0]?.use).toEqual({ input: { series: [1, 2] }, name: 'chart: show' });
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

  test('names the call by the title the harness printed, else by its tool word, else “tool”', async () => {
    // `data.tool` is the ACP KIND (`other`, `execute`): it names nothing a person knows the call by, so the title wins.
    expect(await callOf(entry({ tool: 'other', input: null }, 'chart: show'))).toContain('tool-call: chart: show(');
    expect(await callOf(entry({ tool: 'chart__show' }))).toContain('tool-call: chart__show(');
    expect(await callOf(entry({ tool: '' }, ''))).toContain('tool-call: tool(');
    expect(await callOf(entry(null))).toContain('tool-call: tool(');
    expect(await callOf(entry([1] as never))).toContain('tool-call: tool(');
  });

  test('a title is one line without brackets, so the call line can always be split back into name and input', async () => {
    const log = await callOf(entry({ input: '{"a":1}' }, 'show (all)\nnow'));

    expect(log).toContain('tool-call: show all now({"a":1})');
  });

  test('reads the input back as the value it was: JSON text, an object already, or text that is not JSON', async () => {
    expect(await callOf(entry({ tool: 't', input: '{"a":1}' }))).toContain('t({"a":1})');
    expect(await callOf(entry({ tool: 't', input: { b: 2 } }))).toContain('t({"b":2})');
    expect(await callOf(entry({ tool: 't', input: 'not json' }))).toContain('t("not json")');
    expect(await callOf(entry({ tool: 't' }))).toContain('t({})');
  });
});

/**
 * What the harness really writes for ONE tool call that asked first (a permission row between the call and its results): built by
 * `ferretry-harness/tests/unit/call-result-chain.test.ts` from a real turn's `updateOf` events through the ACP plugin's `reduce`
 * and `transcriptEntries`, and pinned there to this same literal. The app entry is the one `daemon-lib-gaps.test.ts` pins.
 */
const ENTRIES = JSON.parse(
  '[{"id":"s5:tool","at":"2026-02-01T10:00:00.000Z","role":"tool","text":"show","data":{"tool":"execute","status":"pending","input":"{\\"series\\":[1]}"},"tools":{"calls":["p1"]}},{"id":"s5:permission+1","at":"2026-02-01T10:00:00.000Z","role":"system","text":"Asked to allow: show"},{"id":"s6:tool-update","at":"2026-02-01T10:00:00.000Z","role":"tool","text":"in_progress","data":{"status":"in_progress"},"tools":{"results":["p1"]}},{"id":"s7:tool-update","at":"2026-02-01T10:00:00.000Z","role":"tool","text":"chart-result","data":{"status":"completed"},"tools":{"results":["p1"]}}]',
) as TranscriptEntry[];
const APP_ENTRY = {
  id: 's7:app',
  at: '2026-02-01T10:00:00.000Z',
  role: 'tool',
  text: 'App from chart: show',
  data: {
    app: {
      server: 'chart',
      tool: 'show',
      resourceUri: 'ui://chart/view',
      sha256: 'c'.repeat(64),
      bytes: 4,
    },
    call: 'p1',
  },
  tools: { results: ['p1'] },
} as unknown as TranscriptEntry;

const callsOf = async (harness: string, entries: readonly TranscriptEntry[]) =>
  transcriptEntriesFromLog(await logOf(harness, entries), Date.UTC(2026, 1, 1, 12)).flatMap(entry => entry.tools ?? []);

describe('a Ferretry tool result is paired with its call by the call id', () => {
  test('the real output replaces the in_progress update, and neither is a row of its own', async () => {
    const found = await callsOf('ferretry-free', [ENTRIES[0], ENTRIES[2], ENTRIES[3]] as TranscriptEntry[]);

    expect(found.map(call => [call.use.name, call.use.input, call.result?.text, call.orphanResult])).toEqual([
      ['show', { series: [1] }, 'chart-result', undefined],
    ]);
  });

  test('a permission ask between the call and its results does not separate them, app included', async () => {
    const found = await callsOf('ferretry-strict', [...ENTRIES, APP_ENTRY]);

    expect(found).toHaveLength(1);
    expect(found[0]?.result?.text).toBe('chart-result');
    expect(found[0]?.app?.sha256).toBe('c'.repeat(64));
    expect(found[0]?.orphanResult).toBeUndefined();
  });

  test('two calls each take their own results, in whatever order the results come', async () => {
    const second = (entry: TranscriptEntry, id: string, call: string): TranscriptEntry => ({
      ...entry,
      id,
      ...(entry.tools?.calls === undefined ? {} : { tools: { calls: [call] } }),
      ...(entry.tools?.results === undefined ? {} : { tools: { results: [call] } }),
    });
    const entries = [
      ENTRIES[0],
      second(ENTRIES[0] as TranscriptEntry, 's8:tool', 'p2'),
      second(ENTRIES[3] as TranscriptEntry, 's9:tool-update', 'p2'),
      { ...(ENTRIES[3] as TranscriptEntry), text: 'first-result' },
    ] as TranscriptEntry[];

    const found = await callsOf('ferretry-free', entries);

    expect(found.map(call => call.result?.text)).toEqual(['first-result', 'chart-result']);
  });

  test('a result whose call is outside the loaded page is an orphan with its own text, never lent to another call', async () => {
    const found = await callsOf('ferretry-free', [ENTRIES[2], ENTRIES[3]] as TranscriptEntry[]);

    expect(found.map(call => [call.orphanResult, call.result?.text])).toEqual([
      [true, 'in_progress'],
      [true, 'chart-result'],
    ]);
  });

  test('another harness’s entries carry no id marker: they are results, read as they always were', async () => {
    const entries = [ENTRIES[0], ENTRIES[3]] as TranscriptEntry[];
    expect(await logOf('dsh', entries)).not.toContain('[fy-call');

    const found = await callsOf('dsh', entries);

    expect(found.map(call => [call.orphanResult, call.result?.text])).toEqual([
      [true, 'show'],
      [true, 'chart-result'],
    ]);
  });
});
