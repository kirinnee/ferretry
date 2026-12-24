import { describe, expect, test } from 'bun:test';
import { type InnerFileMemo, type InnerReadPorts, readInnerAgents } from '../../../daemon/lib/harness/inner-agents.ts';

const T = (iso: string): number => Date.parse(iso);
const record = (type: string, timestamp: string, usage: boolean): string =>
  JSON.stringify({
    type,
    timestamp,
    message: usage ? { usage: { input_tokens: 1, output_tokens: 1 } } : { content: 'x' },
  });

/** A folder of agent files held in memory; `reads` counts the tails taken, `clock` is the only time there is. */
function folder(files: Readonly<Record<string, string>> | undefined, options: { readonly step?: number } = {}) {
  const reads: string[] = [];
  const state = { files, now: 0, fail: false };
  const io: InnerReadPorts = {
    list: async () => {
      if (state.fail) throw new Error('unreadable');
      return state.files === undefined ? undefined : Object.keys(state.files);
    },
    size: async name => state.files?.[name]?.length,
    tail: async name => {
      reads.push(name);
      state.now += options.step ?? 0;
      return state.files?.[name] ?? '';
    },
    nowMs: () => state.now,
  };
  return { io, reads, state };
}

describe('the agents a Claude started inside itself, read once, bounded', () => {
  test('only an assistant record with usage counts, and its time is the one written INSIDE it', async () => {
    const f = folder({
      'agent-a.jsonl': [
        record('assistant', '2026-12-24T20:00:00.000Z', true),
        record('assistant', '2026-12-24T21:00:00.000Z', true),
      ].join('\n'),
      'agent-b.jsonl': record('assistant', '2026-12-24T20:30:00.000Z', true),
    });
    expect(await readInnerAgents(f.io, new Map())).toEqual({ files: 2, lastUsageAtMs: T('2026-12-24T21:00:00.000Z') });
  });

  test('an empty file, a compaction record, a record without usage and a file with another name are no agent', async () => {
    const f = folder({
      'agent-empty.jsonl': '',
      'agent-compaction.jsonl': '{"type":"model-calls","usage":{"calls":3}}',
      'agent-plain.jsonl': record('assistant', '2026-12-24T20:00:00.000Z', false),
      'calls.jsonl.record': record('assistant', '2026-12-24T20:00:00.000Z', true),
    });
    expect(await readInnerAgents(f.io, new Map())).toBeUndefined();
  });

  test('a cut first line and a half-written last one are skipped, a record with no readable time is not counted', async () => {
    const f = folder({
      'agent-a.jsonl': `{"type":"assistant","message":{"usage":\n${record('assistant', '2026-12-24T20:00:00.000Z', true)}\n{"type":"assis`,
      'agent-b.jsonl': record('assistant', 'not a time', true),
    });
    expect(await readInnerAgents(f.io, new Map())).toEqual({ files: 1, lastUsageAtMs: T('2026-12-24T20:00:00.000Z') });
  });

  test('no folder at all is no agent; a folder that cannot be listed is UNREADABLE, never "none"', async () => {
    expect(await readInnerAgents(folder(undefined).io, new Map())).toBeUndefined();
    const broken = folder({});
    broken.state.fail = true;
    expect(await readInnerAgents(broken.io, new Map())).toEqual({ files: 0, unreadable: true });
  });

  test('the look stops at the FIRST file newer than the membership', async () => {
    const files: Record<string, string> = {};
    for (let n = 0; n < 50; n += 1)
      files[`agent-${String(n).padStart(2, '0')}.jsonl`] = record('assistant', '2026-12-24T22:00:00.000Z', true);
    const f = folder(files);
    const answer = await readInnerAgents(f.io, new Map(), T('2026-12-24T21:00:00.000Z'));
    expect(answer).toEqual({ files: 1, lastUsageAtMs: T('2026-12-24T22:00:00.000Z') });
    expect(f.reads).toHaveLength(1);
  });

  test('a file seen at the same size is not read again; one that grew is read again; a file that is gone is forgotten', async () => {
    const f = folder({
      'agent-a.jsonl': record('assistant', '2026-12-24T20:00:00.000Z', true),
      'agent-b.jsonl': record('assistant', '2026-12-24T20:30:00.000Z', true),
    });
    const memo = new Map<string, InnerFileMemo>();
    await readInnerAgents(f.io, memo);
    expect(f.reads).toHaveLength(2);
    await readInnerAgents(f.io, memo);
    expect(f.reads).toHaveLength(2);
    f.state.files = {
      ...f.state.files,
      'agent-a.jsonl': `${f.state.files?.['agent-a.jsonl']}\n${record('assistant', '2026-12-24T23:00:00.000Z', true)}`,
    };
    const grown = await readInnerAgents(f.io, memo);
    expect(f.reads).toEqual(['agent-a.jsonl', 'agent-b.jsonl', 'agent-a.jsonl']);
    expect(grown?.lastUsageAtMs).toBe(T('2026-12-24T23:00:00.000Z'));
    delete (f.state.files as Record<string, string>)['agent-b.jsonl'];
    await readInnerAgents(f.io, memo);
    expect([...memo.keys()]).toEqual(['agent-a.jsonl']);
  });

  test('a look that takes too long is UNREADABLE with what was seen, and the next look goes on from what was learnt', async () => {
    const files: Record<string, string> = {};
    for (let n = 0; n < 10; n += 1)
      files[`agent-${String(n)}.jsonl`] = record('assistant', '2026-12-24T20:00:00.000Z', true);
    const f = folder(files, { step: 400 });
    const memo = new Map<string, InnerFileMemo>();
    const first = await readInnerAgents(f.io, memo);
    expect(first?.unreadable).toBe(true);
    const readBefore = f.reads.length;
    expect(readBefore).toBeLessThan(10);
    f.state.now = 0;
    await readInnerAgents(f.io, memo);
    expect(f.reads.length).toBeGreaterThan(readBefore);
    expect(f.reads.slice(0, readBefore)).not.toEqual(f.reads.slice(readBefore, readBefore * 2));
  });
});
