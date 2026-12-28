import { describe, expect, it } from 'bun:test';
import {
  isHelperFile,
  isHelperTranscript,
  MAX_HELPER_FILES,
  runningHelpers,
} from '../../../daemon/lib/harness/helper-files.ts';

const launch = (agentId: unknown, more: Record<string, unknown> = {}) => ({
  type: 'user',
  toolUseResult: { agentId, ...more },
});
const inOneFile = (records: readonly (Record<string, unknown> | undefined)[]) => runningHelpers([records]);
const at = (time: string, record: Record<string, unknown>) => ({ ...record, timestamp: time });
const finished = (agentId: string) => ({
  type: 'user',
  message: { role: 'user', content: `<task-notification>\n<task-id>${agentId}</task-id>\n</task-notification>` },
});

describe("which files of a conversation are a helper's", () => {
  it('should take agent-<id>.jsonl and agent-<id>.meta.json with any plain id, and nothing else', () => {
    expect(['agent-a1.jsonl', 'agent-a1.meta.json', 'agent-A_b-9.jsonl'].every(isHelperFile)).toBe(true);
    expect(
      [
        'model-calls',
        'agent-.jsonl',
        'agent-a1.json',
        'agent-a b.jsonl',
        'agent-a/b.jsonl',
        '../agent-a.jsonl',
        'agent-a.jsonl.part',
        'notes.txt',
      ].some(isHelperFile),
    ).toBe(false);
  });

  it('should tell a transcript from a meta file, and cap the number of files', () => {
    expect(isHelperTranscript('agent-a1.jsonl')).toBe(true);
    expect(isHelperTranscript('agent-a1.meta.json')).toBe(false);
    expect(MAX_HELPER_FILES).toBe(2000);
  });
});

describe('a helper that may still run', () => {
  it('should count a background launch (isAsync or async_launched) and leave a foreground result, a bad id and a record with no result', () => {
    // Arrange
    const records = [
      launch('a1', { isAsync: true }),
      launch('a2', { status: 'async_launched' }),
      launch('f1', { status: 'completed' }),
      launch(7, { isAsync: true }),
      { type: 'assistant' },
      undefined,
    ];

    // Act + Assert
    expect(inOneFile(records)).toEqual(['a1', 'a2']);
  });

  it('should read a finished notice by its task id, from any record, and ignore a record that is not one', () => {
    const records = [launch('a1', { isAsync: true }), launch('a2', { isAsync: true })];

    expect(
      inOneFile([...records, finished('a1'), undefined, { type: 'user', message: { content: 'no id here' } }]),
    ).toEqual(['a2']);
  });

  it('should be running only when it was launched in the background and has no notice anywhere, sorted', () => {
    const launched = [
      launch('b2', { isAsync: true }),
      launch('a1', { isAsync: true }),
      launch('c3', { isAsync: true }),
    ];

    expect(inOneFile([...launched, finished('c3')])).toEqual(['a1', 'b2']);
    expect(inOneFile([...launched, finished('a1'), finished('b2'), finished('c3')])).toEqual([]);
    expect(inOneFile([])).toEqual([]);
  });

  it('should count a finished helper spoken to again as running until its second notice, in the order of the records', () => {
    const first = [launch('a1', { isAsync: true }), finished('a1')];

    expect(inOneFile(first)).toEqual([]);
    expect(inOneFile([...first, { type: 'user', toolUseResult: { resumedAgentId: 'a1' } }])).toEqual(['a1']);
    expect(inOneFile([...first, { type: 'user', toolUseResult: { revivedAgentId: 'a1' } }])).toEqual(['a1']);
    expect(inOneFile([...first, { type: 'user', toolUseResult: { resumedAgentId: 'a1' } }, finished('a1')])).toEqual(
      [],
    );
    // A notice BEFORE the launch does not end it; a resumed id with a bad type is no start.
    expect(inOneFile([finished('a1'), launch('a1', { isAsync: true })])).toEqual(['a1']);
    expect(inOneFile([{ type: 'user', toolUseResult: { resumedAgentId: 5 } }])).toEqual([]);
  });

  it('should decide by the records own time across files, not by which file was read first (a helper started by a helper)', () => {
    // (a) the start stands in a helper file, its notice in the main conversation (read first): the notice is LATER, so it ended.
    const main = [
      at('2026-11-01T10:00:00.000Z', launch('a1', { isAsync: true })),
      at('2026-11-01T10:08:00.000Z', finished('a1')),
      at('2026-11-01T10:09:00.000Z', finished('deep')),
    ];
    const helper = [at('2026-11-01T10:05:00.000Z', launch('deep', { isAsync: true }))];
    expect(runningHelpers([main, helper])).toEqual([]);
    // the same notice BEFORE the start in time: it runs (the notice was of an earlier run)
    const earlier = [
      at('2026-11-01T10:00:00.000Z', launch('a1', { isAsync: true })),
      at('2026-11-01T10:01:00.000Z', finished('a1')),
      at('2026-11-01T10:01:30.000Z', finished('deep')),
    ];
    expect(runningHelpers([earlier, helper])).toEqual(['deep']);
  });

  it('should count a helper spoken to again in the main conversation as running when the first notice is in a helper file (b)', () => {
    const main = [
      at('2026-11-01T10:00:00.000Z', launch('a1', { isAsync: true })),
      at('2026-11-01T10:10:00.000Z', { type: 'user', toolUseResult: { resumedAgentId: 'a1' } }),
    ];
    const helper = [at('2026-11-01T10:05:00.000Z', finished('a1'))];
    expect(runningHelpers([main, helper])).toEqual(['a1']);
    // its second notice, later, ends it
    expect(runningHelpers([[...main, at('2026-11-01T10:20:00.000Z', finished('a1'))], helper])).toEqual([]);
  });

  it('should let the notice end it across two files when the times are the same or one is missing, and the place decide inside one file', () => {
    const start = [launch('x1', { isAsync: true })];
    const notice = [finished('x1')];
    // no times at all: across files the notice ends it (as before), in one file the place decides
    expect(runningHelpers([start, notice])).toEqual([]);
    expect(runningHelpers([notice, start])).toEqual([]);
    expect(runningHelpers([[...notice, ...start]])).toEqual(['x1']);
    expect(runningHelpers([[...start, ...notice]])).toEqual([]);
    // the same time, or an unreadable one, is no time
    const same = '2026-11-01T10:00:00.000Z';
    expect(runningHelpers([[at(same, start[0]!)], [at(same, notice[0]!)]])).toEqual([]);
    expect(runningHelpers([[at(same, notice[0]!), at(same, start[0]!)]])).toEqual(['x1']);
    expect(runningHelpers([[at('not a time', start[0]!)], [at(same, notice[0]!)]])).toEqual([]);
    expect(runningHelpers([[{ ...start[0]!, timestamp: 5 }], [at(same, notice[0]!)]])).toEqual([]);
  });
});
