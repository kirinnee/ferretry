/** W4f: what the join preview reports of clashes and waits, and the two rules it shares with the board (the claim queue, wait convergence). */
import { describe, expect, test } from 'bun:test';
import type { BoardDependency } from '../../../contract/index.ts';
import { queueBehindClashes } from '../../../daemon/lib/board/clash-queue.ts';
import { convergeWaits } from '../../../daemon/lib/board/converge-waits.ts';
import { BoardIndex } from '../../../daemon/lib/board/graph.ts';
import { retarget } from '../../../daemon/lib/work/join-copy.ts';
import { joinIntent } from '../../../daemon/lib/work/join.ts';
import { MACHINE, PROJECT, oldQuickLanes } from '../../support/board.ts';
import { JOIN_AT, joinBoard, joinGreen, joinTask, noJoinTrains } from '../../support/join.ts';

const laneSets = new Map([[PROJECT, oldQuickLanes()]]);
const run = async (tasks: ReturnType<typeof joinTask>[], intent = 'F3') =>
  await joinIntent(
    { intent: intent as never, board: joinBoard(tasks), running: new Set(), replaces: [], now: JOIN_AT },
    noJoinTrains,
  );

describe('the join preview reports every clash, whether or not the queue still has a write to make', () => {
  test('a file wait the queue already wrote still shows its clash, and is labelled a file wait', async () => {
    const first = joinGreen('F1');
    const bare = joinTask('F3');
    const queued = queueBehindClashes(bare, bare.files, {
      index: new BoardIndex([first, bare], MACHINE),
      laneSets,
      now: JOIN_AT,
    });
    expect(queued.dependsOn).toHaveLength(1);
    const report = await run([first, queued]);
    expect(report.clashes).toEqual([{ task: 'F3', on: 'F1', ours: 'src/a.ts', theirs: 'src/a.ts' }]);
    expect(report.waits).toEqual([{ task: 'F3', on: 'F1', reason: 'file' }]);
  });

  test('a waiver does not hide the paths that clash, and proposes no wait', async () => {
    const first = joinGreen('F1');
    const waived = joinTask('F3', {}, { dependsOn: [{ task: { id: 'F1' }, until: 'shipped', override: ov() }] });
    const report = await run([first, waived]);
    expect(report.clashes).toEqual([{ task: 'F3', on: 'F1', ours: 'src/a.ts', theirs: 'src/a.ts' }]);
    expect(report.waits).toEqual([]);
  });
});

const ov = () => ({ by: 'owner' as const, reason: 'waive', at: JOIN_AT });

describe('the join preview lists the waits that are not plain local rows, with their full identity', () => {
  test('a recorded hold of an older task on the incoming one is listed as a hold', async () => {
    const holder = joinTask(
      'F1',
      { discovery: { assumptions: [], outcome: { outcome: 'fanned-out', children: ['F3'] } } },
      { files: [] },
    );
    const report = await run([holder, joinTask('F3', { stage: 'spec' }, { files: [] })]);
    expect(report.waits).toEqual([{ task: 'F1', on: 'F3', reason: 'hold' }]);
  });

  test('a hold of the incoming task on a task nobody can read is dangling', async () => {
    const incoming = joinTask(
      'F3',
      { stage: 'spec', discovery: { assumptions: [], outcome: { outcome: 'fanned-out', children: ['F9'] } } },
      { files: [] },
    );
    expect((await run([incoming])).waits).toEqual([{ task: 'F3', on: 'F9', reason: 'hold', dangling: true }]);
  });

  test('a wait of the incoming task on another machine names that machine; a missing local task is dangling', async () => {
    const incoming = joinTask(
      'F3',
      { stage: 'spec' },
      {
        files: [],
        dependsOn: [
          { task: { id: 'F99', machineId: 'elsewhere' }, until: 'shipped' },
          { task: { id: 'F98' }, until: 'shipped' },
        ],
      },
    );
    const report = await run([incoming]);
    expect(report.waits).toContainEqual({ task: 'F3', on: 'F99', reason: 'dependency', machineId: 'elsewhere' });
    expect(report.waits).toContainEqual({ task: 'F3', on: 'F98', reason: 'dependency', dangling: true });
  });
});

describe('the claim queue keeps an independent remote hold when it adds the local wait', () => {
  test('a hold on the task of the same id on another machine stays beside the local file wait', () => {
    const first = joinGreen('F1');
    const remote: BoardDependency = { task: { id: 'F1', machineId: 'elsewhere' }, until: 'released' };
    const incoming = joinTask('F3', {}, { dependsOn: [remote] });
    const queued = queueBehindClashes(incoming, incoming.files, {
      index: new BoardIndex([first, incoming], MACHINE),
      laneSets,
      now: JOIN_AT,
    });
    expect(queued.dependsOn).toContainEqual(remote);
    expect(queued.dependsOn).toContainEqual({ task: { id: 'F1' }, until: 'shipped' });
    expect(queued.dependsOn).toHaveLength(2);
  });
});

describe('convergence keeps the file queue waiver', () => {
  const spec: BoardDependency = { task: { id: 'F3' }, until: 'spec-after' };
  const waiver: BoardDependency = { task: { id: 'F3' }, until: 'shipped', override: ov() };

  test('a spec wait and an overridden ship wait on one target both survive, in either order', () => {
    const target = joinGreen('F3');
    expect(convergeWaits(spec, waiver, target)).toHaveLength(2);
    expect(convergeWaits(waiver, spec, target)).toHaveLength(2);
  });

  test('an overridden wait of another kind is still dropped for the live one', () => {
    const legal: BoardDependency = { task: { id: 'F3' }, until: 'legal-review', override: ov() };
    expect(convergeWaits(spec, legal, joinGreen('F3'))).toEqual([spec]);
  });

  test('two freed rows keep the waiver', () => {
    const other: BoardDependency = { task: { id: 'F3' }, until: 'legal-review', override: ov() };
    for (const pair of [
      [waiver, other],
      [other, waiver],
    ] as const)
      expect(convergeWaits(pair[0], pair[1], joinGreen('F3'))).toEqual([waiver]);
  });

  test('a replacement that would merge them is refused instead of erasing the waiver', () => {
    const victim = joinTask('F1');
    const dependent = joinGreen('F4', {
      files: ['b.ts'],
      dependsOn: [
        { task: { id: 'F1' }, until: 'spec-after' },
        { ...waiver, task: { id: 'F3' } },
      ],
    });
    const board = joinBoard([victim, dependent, joinTask('F3')]);
    const mark = { unit: 'unit-F1', task: 'F1', by: 'F3', source: 'owner' as const, running: false, reason: 'new' };
    const result = retarget(dependent, [mark], board);
    expect(result.refused).toHaveLength(1);
    expect(result.task.dependsOn).toContainEqual(waiver);
  });
});

describe('W4f round 1: the preview lists only the recorded holds that still hold', () => {
  const fannedTo = (child: string) =>
    joinTask(
      'F3',
      { stage: 'spec', discovery: { assumptions: [], outcome: { outcome: 'fanned-out', children: [child] } } },
      { files: [] },
    );

  test('a fan-out to a legacy task on the closed lane is finished: it is not listed (the board still keeps the edge for cycle checks)', async () => {
    const finished = joinTask('F9', {}, { work: undefined, laneId: 'closed', files: [] });
    const report = await run([fannedTo('F9'), finished]);
    expect(report.waits).toEqual([]);
  });

  test('a fan-out to a legacy task still open is listed', async () => {
    const open = joinTask('F9', {}, { work: undefined, files: [] });
    expect((await run([fannedTo('F9'), open])).waits).toEqual([{ task: 'F3', on: 'F9', reason: 'hold' }]);
  });
});
