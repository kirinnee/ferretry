import { describe, expect, test } from 'bun:test';
import { MAX_BOARD_DEPENDENCIES } from '../../../contract/index.ts';
import { joinCycles, joinQueue, retarget } from '../../../daemon/lib/work/join-copy.ts';
import { joinIntent } from '../../../daemon/lib/work/join.ts';
import { JOIN_AT, joinBoard, joinTask, noJoinTrains } from '../../support/join.ts';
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
    const copy = retarget(dependent, [mark], joinBoard([dependent]));
    expect(copy.dependsOn).toEqual([{ task: { id: 'F3' }, until: 'released', note: 'release required' }, remote]);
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
