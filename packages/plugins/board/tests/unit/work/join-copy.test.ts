import { describe, expect, test } from 'bun:test';
import { MAX_BOARD_DEPENDENCIES } from '../../../contract/index.ts';
import { joinCycles, joinQueue, retarget } from '../../../daemon/lib/work/join-copy.ts';
import { joinIntent } from '../../../daemon/lib/work/join.ts';
import { JOIN_AT, joinBoard, joinTask, joinGreen, noJoinTrains } from '../../support/join.ts';
import { MACHINE } from '../../support/board.ts';

const mark = { unit: 'unit-F1', task: 'F1', by: 'F3', source: 'owner' as const, running: false, reason: 'new goal' };
describe('counterfactual dependency and queue writes', () => {
  test('retarget convergence unifies explicit-local refs while remote identities and evidence survive', () => {
    const remote = { task: { id: 'F1', machineId: 'elsewhere' }, until: 'released' };
    const dependent = joinTask(
      'F2',
      {},
      {
        dependsOn: [
          { task: { id: 'F3', machineId: MACHINE }, until: 'shipped' },
          remote,
          { task: { id: 'F1' }, until: 'released', note: 'release required' },
        ],
      },
    );
    const copy = retarget(dependent, [mark], joinBoard([dependent, joinTask('F3')]));
    expect(copy.task.dependsOn).toEqual([{ task: { id: 'F3' }, until: 'released', note: 'release required' }, remote]);
    expect(dependent.dependsOn).toHaveLength(3);
  });
  test('an existing unrelated queue refusal remains history, while a newly exhausted dependency cap refuses', async () => {
    const first = joinTask('F1', {}, { dependsOn: [{ task: { id: 'F2' }, until: 'shipped' }] });
    const second = joinTask('F2');
    const incoming = joinTask('F3', {}, { files: ['new'] });
    const report = await joinIntent(
      { intent: 'F3', board: joinBoard([first, second, incoming]), now: JOIN_AT, running: new Set(), replaces: [] },
      noJoinTrains,
    );
    expect(report.refused).toEqual([]);
    const full = joinTask(
      'F3',
      {},
      {
        dependsOn: Array.from({ length: MAX_BOARD_DEPENDENCIES }, (_, i) => ({
          task: { id: `F${i + 100}` },
          until: 'shipped',
        })),
      },
    );
    const refused = joinQueue(joinBoard([joinTask('F1'), full]), joinBoard([joinTask('F1')]), JOIN_AT);
    expect(refused.refused[0]?.reason).toBe('refused');
    expect(refused.refused[0]?.message).toContain('most dependencies');
  });
  test('canonical event feasibility refuses a retarget to a task that can never build', () => {
    const waiter = joinTask('F2', {}, { dependsOn: [{ task: { id: 'F3' }, until: 'build-after', freedBy: 'built' }] });
    const base = joinTask('F3');
    const act = joinTask('F3', { kind: 'act', triage: { ...base.work!.triage!, kind: 'act' } });
    expect(() => joinCycles(joinBoard([waiter, act]), new Set(['F2']))).toThrow('will never be built');
  });
});

test('r2 R1: independent converging conditions survive on the copy and refuse before any train projection', async () => {
  const victim = joinTask('F1');
  const incoming = joinTask('F3');
  for (const reverse of [false, true]) {
    const rows = [
      { task: { id: 'F1' }, until: 'build-after' },
      { task: { id: 'F3' }, until: 'conflict' },
    ];
    const dependent = joinGreen('F2', { files: ['other'], dependsOn: reverse ? rows.reverse() : rows });
    const board = joinBoard([victim, dependent, incoming]);
    const before = structuredClone(board.index.cards);
    const copy = retarget(dependent, [mark], board);
    expect(copy.task.dependsOn).toHaveLength(2);
    expect(copy.task.dependsOn.every(row => row.task.id === 'F3')).toBe(true);
    expect(copy.refused).toEqual([
      { task: 'F2', reason: 'refused', message: 'two independent conditions on F3; resolve them before replacing' },
    ]);
    const report = await joinIntent(
      { intent: 'F3', board, running: new Set(), replaces: [mark], now: JOIN_AT },
      async () => {
        throw new Error('independent holds must never reach W3');
      },
    );
    expect(report.refused).toEqual(copy.refused);
    expect(report.trains).toEqual([]);
    expect(board.index.cards).toEqual(before);
  }
});

test('r2 R1: a third implying condition can absorb both previous conditions in every input order', () => {
  const rows = [
    { task: { id: 'F1' }, until: 'released' },
    { task: { id: 'F3' }, until: 'conflict' },
    { task: { id: 'F4' }, until: 'shipped' },
  ];
  const green = joinGreen('F3');
  for (const order of [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ]) {
    const dependent = joinTask('F2', {}, { dependsOn: order.map(i => rows[i]!) });
    const copy = retarget(dependent, [mark, { ...mark, task: 'F4' }], joinBoard([dependent, green]));
    expect(copy.refused).toEqual([]);
    expect(copy.task.dependsOn).toEqual([{ task: { id: 'F3' }, until: 'released' }]);
  }
});
