import { describe, expect, test } from 'bun:test';
import { type Task, type PrLink, workSpecOf } from '../../../contract/index.ts';
import { WorkJoinRead } from '../../../daemon/lib/work/join-read.ts';
import { joinTrainsOf } from '../../../daemon/lib/work/join-trains.ts';
import { OTHER_PROJECT } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const green: PrLink = {
  url: 'https://github.com/example/work/pull/1',
  number: 1,
  repo: 'example/work',
  state: 'open',
  draft: false,
  checks: 'passing',
  mergedAt: null,
  mergeSha: null,
  releasedIn: null,
  polledAt: null,
};
const task = (id: string, files: string[], over: Partial<Task> = {}): Task =>
  workTask(
    {
      triage: triage(),
      spec: workSpecOf({ version: 1, markdown: '## Goal\nThe shaped goal\n' }),
    },
    { id, files, links: { prs: [green], branch: null, commits: [], docs: [] }, ...over },
  );
const read = (source: Task[]) =>
  new WorkJoinRead({
    tasks: async () => source,
    running: async () => new Set(),
    now: () => '2026-12-20T10:00:00.000Z',
    trains: joinTrainsOf,
  });

describe('join projections through the published W3 rules', () => {
  test('should hold a ready unit when its newly coupled intent is still building, without changing stored tasks', async () => {
    // Arrange
    const source = [task('F1', ['a']), task('F3', ['a'], { links: { prs: [], branch: null, commits: [], docs: [] } })];
    const before = structuredClone(source);
    // Act
    const report = await read(source).read('F3');
    // Assert
    expect(report.trains).toEqual([{ unit: 'unit-F1', before: 'train-1', after: null }]);
    expect(source).toEqual(before);
  });
  test.each(['shipped', 'stack-after'])(
    'should preserve a %s wait across projects when composing trains',
    async until => {
      // Arrange
      const source = [
        task('F1', ['a'], { dependsOn: [{ task: { id: 'F3' }, until }] }),
        task('F3', ['b'], { projectId: OTHER_PROJECT }),
      ];
      // Act
      const report = await read(source).read('F3');
      // Assert
      expect(report.trains).toEqual([
        { unit: 'unit-F1', before: null, after: until === 'shipped' ? 'train-2' : 'train-1' },
        { unit: 'unit-F3', before: null, after: 'train-1' },
      ]);
    },
  );
  test('should retain a stacked dependent when a spec replacement redirects its wait', async () => {
    // Arrange
    const source = [
      task('F1', ['a']),
      task('F2', ['b'], { projectId: OTHER_PROJECT, dependsOn: [{ task: { id: 'F1' }, until: 'stack-after' }] }),
      task('F3', ['a']),
    ];
    // Act
    const report = await read(source).read('F3', ['F1'], 'The new goal replaces this work');
    // Assert
    expect(report.waits).toEqual([{ task: 'F2', on: 'F3', reason: 'dependency' }]);
    expect(report.trains).toEqual([
      { unit: 'unit-F1', before: 'train-1', after: null },
      { unit: 'unit-F3', before: null, after: 'train-1' },
    ]);
  });
  test('should keep a local wait when a remote task has the same number', async () => {
    // Arrange
    const source = [
      task('F1', ['a'], {
        dependsOn: [
          { task: { id: 'F3', machineId: 'elsewhere' }, until: 'stack-after' },
          { task: { id: 'F3' }, until: 'shipped' },
        ],
      }),
      task('F3', ['b'], { projectId: OTHER_PROJECT }),
    ];
    // Act
    const report = await read(source).read('F3');
    // Assert
    expect(report.trains).toEqual([
      { unit: 'unit-F1', before: null, after: 'train-2' },
      { unit: 'unit-F3', before: null, after: 'train-1' },
    ]);
  });
  test('should project an empty graph as no train', () => {
    // Act + Assert
    expect([...joinTrainsOf([]).positions([], [], [])]).toEqual([]);
  });
});
