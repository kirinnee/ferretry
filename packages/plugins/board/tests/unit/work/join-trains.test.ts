import { describe, expect, test } from 'bun:test';
import { joinIntent } from '../../../daemon/lib/work/join.ts';
import { joinTrainsOf } from '../../../daemon/lib/work/join-trains.ts';
import { JOIN_AT, joinBoard, joinGreen, joinReader, joinTask } from '../../support/join.ts';
import { OTHER_PROJECT } from '../../support/board.ts';

describe('async canonical W3 projection on a no-write snapshot', () => {
  test('reports no move when an existing PR keeps its train and disjoint incoming work has no PR yet', async () => {
    const tasks = [joinGreen('F1', { files: ['old'] }), joinTask('F3', {}, { files: ['new'] })];
    const report = await joinReader(tasks, joinTrainsOf).read('F3');
    expect(report.units[0]?.tasks).toEqual(['F3']);
    expect(report.trains).toEqual([]);
  });
  test('uses canonical PR identity and the same fixed time without mutating source rows', async () => {
    const tasks = [joinGreen('F3')];
    const before = structuredClone(tasks);
    const report = await joinReader(tasks, joinTrainsOf).read('F3');
    expect(report.trains).toEqual([
      { pr: 'example/work#3', url: 'https://github.com/example/work/pull/3', before: null, after: 'train-1' },
    ]);
    expect(tasks).toEqual(before);
    const alias = joinGreen('F3');
    alias.links.prs[0]!.repo = 'Example/Work';
    alias.links.prs[0]!.url = 'https://github.com/Example/Work/pull/3';
    const view = await joinTrainsOf(joinBoard([alias]), JOIN_AT);
    expect([...view.positions.keys()]).toEqual(['example/work#3']);
  });
  test.each([false, true])(
    'R4: release remains held after converging shipped/released targets (reversed=%s)',
    async reverse => {
      const rows = [
        { task: { id: 'F3' }, until: 'shipped' },
        { task: { id: 'F1' }, until: 'released' },
      ];
      const tasks = [
        joinGreen('F1'),
        joinGreen('F2', { projectId: OTHER_PROJECT, files: ['other'], dependsOn: reverse ? rows.reverse() : rows }),
        joinGreen('F3'),
      ];
      const report = await joinReader(tasks, joinTrainsOf).read('F3', ['F1'], 'new goal', { kind: 'owner' });
      expect(report.refused).toEqual([]);
      expect(report.waits).toEqual([{ task: 'F2', on: 'F3', reason: 'dependency' }]);
      expect(report.trains.some(move => move.pr === 'example/work#2' && move.after !== null)).toBe(false);
      expect(report.trains).toContainEqual({
        pr: 'example/work#1',
        url: 'https://github.com/example/work/pull/1',
        before: 'train-1',
        after: null,
      });
      expect(report.trains).toContainEqual({
        pr: 'example/work#3',
        url: 'https://github.com/example/work/pull/3',
        before: null,
        after: 'train-1',
      });
      const snapshot: unknown[] = [];
      await joinIntent(
        {
          intent: 'F3',
          board: joinBoard(tasks),
          now: JOIN_AT,
          running: new Set(),
          replaces: [{ task: 'F1', by: 'F3', source: 'owner', reason: 'new goal' }],
        },
        async (board, at) => {
          if (board.index.get({ id: 'F3' })) snapshot.push(board.index.get({ id: 'F2' })?.dependsOn);
          return joinTrainsOf(board, at);
        },
      );
      expect(snapshot).toEqual([[{ task: { id: 'F3' }, until: 'released' }]]);
    },
  );
  test('keeps remote prerequisites and unreadable facts held, and does not invent head-bound green evidence', async () => {
    const remote = joinGreen('F3', { dependsOn: [{ task: { id: 'F9', machineId: 'elsewhere' }, until: 'shipped' }] });
    expect((await joinTrainsOf(joinBoard([remote]), JOIN_AT)).positions.size).toBe(0);
    const noHead = joinGreen('F3');
    delete noHead.links.prs[0]!.checksRevision;
    expect((await joinTrainsOf(joinBoard([noHead]), JOIN_AT)).positions.size).toBe(0);
    expect((await joinTrainsOf(joinBoard([], { unreadable: ['F9'] }), JOIN_AT)).unreadable).toEqual(['F9']);
    expect((await joinTrainsOf(joinBoard([]), JOIN_AT)).positions.size).toBe(0);
  });
  test('retains stored ship waivers and reads real lane sets for legacy blockers', async () => {
    const legacy = joinTask('F2', {}, { work: undefined, laneId: 'closed', files: [] });
    const ready = joinGreen('F3', { dependsOn: [{ task: { id: 'F2' }, until: 'shipped' }] });
    expect((await joinTrainsOf(joinBoard([legacy, ready]), JOIN_AT)).positions.size).toBe(1);
    const waived = joinGreen('F3', {
      dependsOn: [{ task: { id: 'F9' }, until: 'shipped', override: { by: 'owner', at: JOIN_AT, reason: 'waived' } }],
    });
    expect((await joinTrainsOf(joinBoard([waived]), JOIN_AT)).positions.size).toBe(1);
  });
  test('W3 owns oversize planning-unit holds and repository ordering', async () => {
    const tasks = Array.from({ length: 13 }, (_, i) => joinGreen(`F${i + 1}`));
    expect((await joinTrainsOf(joinBoard(tasks), JOIN_AT)).positions.size).toBe(0);
    const first = joinGreen('F1', { files: ['one'] });
    const second = joinGreen('F3', { files: ['two'] });
    second.links.prs[0]!.repo = 'example/second';
    second.links.prs[0]!.url = 'https://github.com/example/second/pull/3';
    first.links.prs.push(second.links.prs[0]!);
    const view = await joinTrainsOf(
      joinBoard([first], { repoOrders: new Map([[first.projectId, ['example/work', 'example/second']]]) }),
      JOIN_AT,
    );
    expect(view.positions.get('example/work#1')?.train).toBe('train-1');
    expect(view.positions.get('example/second#3')?.train).toBe('train-2');
  });
});

test.each([false, true])(
  'r2 R1: a release absorbs conflict without losing the release gate (reverse=%s)',
  async reverse => {
    const { dependencyStatus, BoardIndex } = await import('../../../daemon/lib/board/graph.ts');
    const { convergeWaits } = await import('../../../daemon/lib/board/converge-waits.ts');
    const { CardSchema } = await import('../../../contract/index.ts');
    const { MACHINE } = await import('../../support/board.ts');
    const rows = [
      { task: { id: 'F1' }, until: 'released' },
      { task: { id: 'F3' }, until: 'conflict' },
    ];
    const tasks = [
      joinGreen('F1'),
      joinGreen('F2', { projectId: OTHER_PROJECT, files: ['other'], dependsOn: reverse ? rows.reverse() : rows }),
      joinGreen('F3'),
    ];
    const snapshots: import('../../../contract/index.ts').Task[][] = [];
    const report = await joinReader(tasks, async (board, at) => {
      if (board.index.get({ id: 'F3' })) snapshots.push([...board.index.cards]);
      return joinTrainsOf(board, at);
    }).read('F3', ['F1'], 'new goal', { kind: 'owner' });
    expect(report.refused).toEqual([]);
    expect(report.trains.some(move => move.pr === 'example/work#2' && move.after !== null)).toBe(false);
    expect(snapshots[0]?.find(task => task.id === 'F2')?.dependsOn).toEqual([
      { task: { id: 'F3' }, until: 'released' },
    ]);
    const base = joinGreen('F3');
    const merged = CardSchema.parse({
      ...base,
      work: { ...base.work, stage: 'built', milestones: { builtAt: JOIN_AT } },
      links: {
        ...base.links,
        prs: base.links.prs.map(pr => ({ ...pr, state: 'merged', mergedAt: JOIN_AT, mergeSha: 'a'.repeat(40) })),
      },
    });
    const release = { task: { id: 'F3' }, until: 'released' },
      conflict = { task: { id: 'F3' }, until: 'conflict' };
    const index = new BoardIndex([merged], MACHINE),
      lanes = joinBoard([merged]).laneSets;
    expect(dependencyStatus(release, index, lanes)).toBe('open');
    expect(dependencyStatus(conflict, index, lanes)).toBe('freed');
    const kept = reverse ? convergeWaits(conflict, release, merged) : convergeWaits(release, conflict, merged);
    expect(kept).toEqual([release]);
    expect(dependencyStatus(kept[0]!, index, lanes)).toBe('open');
    const waiter = joinGreen('F2', { projectId: OTHER_PROJECT, files: ['other'], dependsOn: [...kept] });
    expect((await joinTrainsOf(joinBoard([waiter, merged]), JOIN_AT)).positions.has('example/work#2')).toBe(false);
    merged.links.prs[0]!.releasedIn = { version: '1.0.0', tag: 'v1.0.0', at: JOIN_AT };
    expect((await joinTrainsOf(joinBoard([waiter, merged]), JOIN_AT)).positions.has('example/work#2')).toBe(true);
  },
);
