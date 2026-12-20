import { describe, expect, test } from 'bun:test';
import { type Task, type PrLink, workSpecOf } from '../../../contract/index.ts';
import { BoardIndex, type LaneSets } from '../../../daemon/lib/board/graph.ts';
import { joinTasksOf } from '../../../daemon/lib/work/join-read.ts';
import type { TrainBoard } from '../../../daemon/lib/work/trains-read.ts';
import { WorkJoinRead } from '../../../daemon/lib/work/join-read.ts';
import { joinTrainsOf } from '../../../daemon/lib/work/join-trains.ts';
import { OTHER_PROJECT, PROJECT, oldQuickLanes } from '../../support/board.ts';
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
  polledAt: '2026-12-20T09:00:00.000Z',
};
const task = (id: string, files: string[], over: Partial<Task> = {}): Task =>
  workTask(
    {
      triage: triage(),
      spec: workSpecOf({ version: 1, markdown: '## Goal\nThe shaped goal\n' }),
    },
    {
      id,
      files,
      links: {
        prs: [{ ...green, number: Number(id.slice(1)), url: `https://github.com/example/work/pull/${id.slice(1)}` }],
        branch: null,
        commits: [],
        docs: [],
      },
      ...over,
    },
  );
const board = (source: Task[], laneSets: LaneSets = new Map()): TrainBoard => ({
  index: new BoardIndex(source, source[0]?.machineId ?? ''),
  laneSets,
  unreadable: [],
});
const read = (source: Task[]) =>
  new WorkJoinRead({
    board: async () => board(source),
    running: async () => new Set(),
    now: () => '2026-12-20T10:00:00.000Z',
    trains: joinTrainsOf,
  });

describe('join projections through the published W3 rules', () => {
  test('should hold a merge group when an incoming task shares its PR but is still building, without changing stored tasks', async () => {
    // Arrange
    const source = [
      task('F1', ['a']),
      task('F3', ['a'], { links: { prs: [{ ...green, draft: true }], branch: null, commits: [], docs: [] } }),
    ];
    const before = structuredClone(source);
    // Act
    const report = await read(source).read('F3');
    // Assert
    expect(report.trains).toEqual([{ group: 'merge-F1', before: 'train-1', after: null }]);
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
        { group: 'merge-F1', before: null, after: until === 'shipped' ? 'train-2' : 'train-1' },
        { group: 'merge-F3', before: null, after: 'train-1' },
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
      { group: 'merge-F1', before: 'train-1', after: null },
      { group: 'merge-F3', before: null, after: 'train-1' },
    ]);
  });
  test('should keep a local wait when a remote task has the same number', async () => {
    // Arrange
    const source = [
      task('F1', ['a'], {
        dependsOn: [
          {
            task: { id: 'F3', machineId: 'elsewhere' },
            until: 'stack-after',
            override: { by: 'owner', at: '2026-12-20T10:00:00.000Z', reason: 'remote wait waived' },
          },
          { task: { id: 'F3' }, until: 'shipped' },
        ],
      }),
      task('F3', ['b'], { projectId: OTHER_PROJECT }),
    ];
    // Act
    const report = await read(source).read('F3');
    // Assert
    expect(report.trains).toEqual([
      { group: 'merge-F1', before: null, after: 'train-2' },
      { group: 'merge-F3', before: null, after: 'train-1' },
    ]);
  });
  test('should keep a ready merge group on its train when incoming work has no PR yet', async () => {
    // Arrange
    const source = [task('F1', ['a']), task('F3', ['a'], { links: { prs: [], branch: null, commits: [], docs: [] } })];
    // Act
    const report = await read(source).read('F3');
    // Assert
    expect(report.units[0]?.tasks).toEqual(['F1', 'F3']);
    expect(report.trains).toEqual([]);
  });
  test('should preserve an explicit waiver in both graph snapshots', async () => {
    // Arrange
    const source = [
      task('F1', ['a'], {
        dependsOn: [
          {
            task: { id: 'F3' },
            until: 'shipped',
            override: { by: 'owner', at: '2026-12-20T10:00:00.000Z', reason: 'owner waived' },
          },
        ],
      }),
      task('F3', ['b'], { projectId: OTHER_PROJECT }),
    ];
    // Act
    const report = await read(source).read('F3');
    // Assert
    expect(report.waits).toEqual([]);
    expect(report.trains).toEqual([{ group: 'merge-F3', before: null, after: 'train-1' }]);
  });
  test('should retain non-unit blocker facts and use their real lane set', () => {
    // Arrange
    const source = [
      task('F1', ['a'], { dependsOn: [{ task: { id: 'F2' }, until: 'shipped' }] }),
      task('F2', [], { laneId: 'closed', work: undefined, links: { prs: [], branch: null, commits: [], docs: [] } }),
    ];
    const snapshot = board(source, new Map([[PROJECT, oldQuickLanes()]]));
    // Act
    const positions = joinTrainsOf(snapshot).positions(
      joinTasksOf(
        source.filter(task => task.work !== undefined),
        new Set(),
      ),
      [],
    );
    // Assert
    expect([...positions]).toEqual([['merge-F1', 'train-1']]);
  });
  test('should preserve a remote prerequisite as a hold under the canonical merge gate', () => {
    // Arrange
    const source = [
      task('F1', ['a'], { dependsOn: [{ task: { id: 'F9', machineId: 'elsewhere' }, until: 'shipped' }] }),
    ];
    // Act
    const positions = joinTrainsOf(board(source)).positions(joinTasksOf(source, new Set()), []);
    // Assert
    expect([...positions]).toEqual([]);
  });
  test('should let W3 hold every merge group when joining pushes a planning unit over the PR cap', async () => {
    // Arrange
    const source = Array.from({ length: 13 }, (_, at) => task(`F${at + 1}`, ['a']));
    // Act
    const report = await read(source).read('F13');
    // Assert
    expect(report.units[0]?.tasks).toHaveLength(13);
    expect(report.trains).toHaveLength(12);
    expect(report.trains.every(move => move.before !== null && move.after === null)).toBe(true);
  });
  test('should project an empty graph as no train', () => {
    // Act + Assert
    expect([...joinTrainsOf(board([])).positions([], [])]).toEqual([]);
  });
});
