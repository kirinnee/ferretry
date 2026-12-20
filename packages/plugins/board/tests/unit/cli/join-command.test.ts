import { describe, expect, test } from 'bun:test';
import { boardJoin, joinLines } from '../../../cli/lib/join-command.ts';
import type { WorkJoinReport } from '../../../contract/work-join.ts';
import { PROJECT } from '../../support/board.ts';

const report = (over: Partial<WorkJoinReport> = {}): WorkJoinReport => ({
  at: '2026-12-20T10:00:00.000Z',
  intent: 'F3',
  refused: [],
  units: [],
  invalidations: [],
  waits: [],
  clashes: [],
  trains: [],
  approval: 'lead',
  ...over,
});

describe('fy board join', () => {
  test('should print every impact before any work starts, including loops and running replacements', () => {
    // Arrange + Act
    const lines = joinLines(
      report({
        units: [
          { id: 'unit-F1', project: PROJECT, tasks: ['F1', 'F3'], files: ['a'], links: [], cycle: ['F1', 'F3'] },
          { id: 'unit-F4', project: PROJECT, tasks: ['F4'], files: [], links: [], cycle: [] },
        ],
        invalidations: [
          { unit: 'unit-F1', task: 'F1', by: 'F3', reason: 'new goal', source: 'spec', running: true },
          { unit: 'unit-F2', task: 'F2', by: 'F3', reason: 'obsolete', source: 'lead', running: false },
        ],
        waits: [{ task: 'F3', on: 'F1', reason: 'file' }],
        clashes: [{ task: 'F3', on: 'F1', ours: 'a', theirs: 'a' }],
        trains: [
          { pr: 'example/work#1', url: 'https://github.com/example/work/pull/1', before: 'train-1', after: null },
          { pr: 'example/work#3', url: 'https://github.com/example/work/pull/3', before: null, after: 'train-2' },
        ],
        approval: 'owner',
      }),
    );
    // Assert
    expect(lines.join('\n')).toContain("apply needs the owner's yes");
    expect(lines.join('\n')).toContain('dependency loop: &F1, &F3');
    expect(lines.join('\n')).toContain('owner yes required');
    expect(lines.join('\n')).toContain('invalidates &F2');
    expect(lines.join('\n')).toContain('&F3 waits on &F1');
    expect(lines.join('\n')).toContain('clash: &F3 a / &F1 a');
    expect(lines.join('\n')).toContain('train-1 -> none');
    expect(lines.join('\n')).toContain('none -> train-2');
  });
  test('should show shaping refusals without claiming the intent joined', () => {
    // Arrange + Act
    // Assert
    expect(joinLines(report({ refused: [{ task: 'F3', reason: 'unshaped' }] }))).toEqual(['&F3: unshaped']);
  });
  test('should return a failing exit status while keeping an unshaped report readable', async () => {
    // Arrange
    const out: string[] = [];
    const client = { call: async <T>() => report({ refused: [{ task: 'F3', reason: 'unshaped' }] }) as T };
    // Act
    const code = await boardJoin(client, { success: line => out.push(line), diagnostic: () => {} }, 'F3', {
      json: true,
    });
    // Assert
    expect(code).toBe(1);
    expect(JSON.parse(out[0] ?? '').refused).toEqual([{ task: 'F3', reason: 'unshaped' }]);
  });
  test('should parse references and JSON output using the published response schema', async () => {
    // Arrange + Act
    const calls: unknown[] = [];
    const out: string[] = [];
    const client = {
      call: async <T>(...args: unknown[]) => {
        calls.push(args);
        return report() as T;
      },
    };
    const output = { success: (line: string) => out.push(line), diagnostic: () => {} };
    await boardJoin(client, output, '&F3', { json: true, replaces: '&F1,F2', reason: 'new goal' });
    // Assert
    expect(JSON.parse(out[0] ?? '')).toEqual(report());
    expect(calls).toEqual([
      [
        'GET /v1/board/work/join/:taskId',
        { params: { taskId: 'F3' }, query: { replaces: 'F1,F2', reason: 'new goal' } },
      ],
    ]);
    await boardJoin(client, output, 'F3', { json: false });
    expect(out[1]).toContain('Join preview for &F3');
  });
  test('should refuse invalid references, cross-machine previews, empty reasons and a drifting response', async () => {
    // Arrange + Act
    let calls = 0;
    const client = {
      call: async <T>() => {
        calls++;
        return { nope: true } as T;
      },
    };
    const output = { success: () => {}, diagnostic: () => {} };
    // Assert
    await expect(boardJoin(client, output, 'bad', { json: false })).rejects.toThrow();
    await expect(boardJoin(client, output, 'elsewhere/F3', { json: false })).rejects.toThrow();
    await expect(boardJoin(client, output, 'F3', { json: false, replaces: 'elsewhere/F1' })).rejects.toThrow();
    await expect(boardJoin(client, output, 'F3', { json: false, reason: ' ' })).rejects.toThrow();
    expect(calls).toBe(0);
    await expect(boardJoin(client, output, 'F3', { json: false })).rejects.toThrow();
    expect(calls).toBe(1);
  });
});
