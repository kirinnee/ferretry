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
    expect(runningHelpers(records)).toEqual(['a1', 'a2']);
  });

  it('should read a finished notice by its task id, from any record, and ignore a record that is not one', () => {
    const records = [launch('a1', { isAsync: true }), launch('a2', { isAsync: true })];

    expect(
      runningHelpers([...records, finished('a1'), undefined, { type: 'user', message: { content: 'no id here' } }]),
    ).toEqual(['a2']);
  });

  it('should be running only when it was launched in the background and has no notice anywhere, sorted', () => {
    const launched = [
      launch('b2', { isAsync: true }),
      launch('a1', { isAsync: true }),
      launch('c3', { isAsync: true }),
    ];

    expect(runningHelpers([...launched, finished('c3')])).toEqual(['a1', 'b2']);
    expect(runningHelpers([...launched, finished('a1'), finished('b2'), finished('c3')])).toEqual([]);
    expect(runningHelpers([])).toEqual([]);
  });

  it('should count a finished helper spoken to again as running until its second notice, in the order of the records', () => {
    const first = [launch('a1', { isAsync: true }), finished('a1')];

    expect(runningHelpers(first)).toEqual([]);
    expect(runningHelpers([...first, { type: 'user', toolUseResult: { resumedAgentId: 'a1' } }])).toEqual(['a1']);
    expect(runningHelpers([...first, { type: 'user', toolUseResult: { revivedAgentId: 'a1' } }])).toEqual(['a1']);
    expect(
      runningHelpers([...first, { type: 'user', toolUseResult: { resumedAgentId: 'a1' } }, finished('a1')]),
    ).toEqual([]);
    // A notice BEFORE the launch does not end it; a resumed id with a bad type is no start.
    expect(runningHelpers([finished('a1'), launch('a1', { isAsync: true })])).toEqual(['a1']);
    expect(runningHelpers([{ type: 'user', toolUseResult: { resumedAgentId: 5 } }])).toEqual([]);
  });
});
