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

  test('200 files seen at their size, then a 201st that is new: the next look reads only the new one and finds it', async () => {
    const files: Record<string, string> = {};
    for (let n = 0; n < 200; n += 1)
      files[`agent-${String(n).padStart(3, '0')}.jsonl`] = record('assistant', '2026-12-24T10:00:00.000Z', true);
    const f = folder(files);
    const memo = new Map<string, InnerFileMemo>();
    const since = T('2026-12-24T21:00:00.000Z');
    const first = await readInnerAgents(f.io, memo, since);
    expect(first?.unreadable).toBeUndefined();
    files['agent-200.jsonl'] = record('assistant', '2026-12-24T22:00:00.000Z', true);
    f.state.files = files;
    const second = await readInnerAgents(f.io, memo, since);
    expect(second).toEqual({ files: 201, lastUsageAtMs: T('2026-12-24T22:00:00.000Z') });
  });

  test('more new files than one look may read: UNREADABLE with what was seen, and the look after it goes on', async () => {
    const files: Record<string, string> = {};
    for (let n = 0; n < 201; n += 1)
      files[`agent-${String(n).padStart(3, '0')}.jsonl`] = record('assistant', '2026-12-24T10:00:00.000Z', true);
    const f = folder(files);
    const memo = new Map<string, InnerFileMemo>();
    const first = await readInnerAgents(f.io, memo);
    expect(first).toMatchObject({ files: 200, unreadable: true });
    const second = await readInnerAgents(f.io, memo);
    expect(second).toEqual({ files: 201, lastUsageAtMs: T('2026-12-24T10:00:00.000Z') });
  });

  test('more files than one look walks at all: UNREADABLE', async () => {
    const files: Record<string, string> = {};
    for (let n = 0; n < 2_001; n += 1) files[`agent-${String(n)}.jsonl`] = '';
    const answer = await readInnerAgents(folder(files).io, new Map());
    expect(answer?.unreadable).toBe(true);
  });

  test('a file whose last record is bigger than the piece taken may hide an agent: UNREADABLE, never none', async () => {
    const f = folder({
      'agent-big.jsonl': `{"type":"assistant","message":{"usage":{},"content":"${'x'.repeat(300 * 1024)}"}}`,
    });
    const answer = await readInnerAgents(f.io, new Map());
    expect(answer?.unreadable).toBe(true);
  });
});
