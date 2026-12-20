import { describe, expect, test } from 'bun:test';
import { boardTrains, trainLines } from '../../../cli/lib/trains-command.ts';
import type { WorkTrain, WorkTrainHeldGroup, WorkTrainsReport } from '../../../contract/work-trains.ts';

const project = '11111111-1111-4111-8111-111111111111';
const train = (over: Partial<WorkTrain> = {}): WorkTrain => ({
  id: 'train-1',
  groups: [{ group: 'merge-F1', project, tasks: ['F1'], prs: ['https://github.com/o/r/pull/1'], passed: [] }],
  tasks: ['F1'],
  prs: ['https://github.com/o/r/pull/1'],
  files: [],
  ...over,
});
const report = (trains: readonly WorkTrain[], held: readonly WorkTrainHeldGroup[] = []): WorkTrainsReport => ({
  at: '2026-12-20T10:00:00.000Z',
  cap: 12,
  trains: [...trains],
  held: [...held],
});
const heldBecause = (why: WorkTrainHeldGroup['why']): WorkTrainHeldGroup => ({
  group: 'merge-F9',
  project,
  tasks: ['F9', 'F10'],
  prs: [],
  why,
});
const member = (group: string, because: WorkTrain['groups'][number]['passed'][number]['because']) => ({
  group,
  project,
  tasks: [group.slice(6)],
  prs: [],
  passed: [{ train: 1, because }],
});

describe('fy board trains', () => {
  test('says when no task is ready to merge', () => {
    expect(trainLines(report([]))).toEqual(['no trains: no task is ready to merge']);
  });

  test('names each train with its groups in merge order and why a group did not ride an earlier train', () => {
    const second = train({
      id: 'train-2',
      groups: [
        member('merge-F2', { kind: 'waits', on: 'merge-F1' }),
        member('merge-F4', { kind: 'stacked', on: 'merge-F2' }),
        member('merge-F5', { kind: 'clash', with: 'merge-F1', path: 'a.ts' }),
        member('merge-F6', { kind: 'full', used: 12, cap: 12 }),
      ],
      tasks: ['F2', 'F4', 'F5', 'F6'],
      prs: ['a', 'b'],
    });
    expect(trainLines(report([train(), second]))).toEqual([
      'train-1 (1 of 12 pull requests): merge-F1',
      'train-2 (2 of 12 pull requests): merge-F2, merge-F4, merge-F5, merge-F6',
      '  merge-F2 not on train-1: it waits for merge-F1',
      '  merge-F4 not on train-1: it is stacked on merge-F2, which rides later',
      '  merge-F5 not on train-1: it and merge-F1 both claim a.ts',
      '  merge-F6 not on train-1: it holds 12 of 12 pull requests already',
    ]);
  });

  test('says why each held group rides no train', () => {
    expect(
      trainLines(
        report(
          [],
          [
            heldBecause({ kind: 'building', tasks: ['F9'] }),
            heldBecause({ kind: 'open-wait', task: 'F9', on: 'F2' }),
            heldBecause({ kind: 'behind', on: 'merge-F3' }),
            heldBecause({ kind: 'cycle', tasks: ['F9', 'F10'] }),
            heldBecause({ kind: 'oversize', size: 13, cap: 12 }),
          ],
        ),
      ),
    ).toEqual([
      'held merge-F9 (&F9 -> &F10): not ready to merge yet: &F9',
      'held merge-F9 (&F9 -> &F10): &F9 waits for &F2, and merging cannot free that wait',
      'held merge-F9 (&F9 -> &F10): it waits for merge-F3, which is held',
      'held merge-F9 (&F9 -> &F10): waits go in a circle through &F9, &F10',
      'held merge-F9 (&F9 -> &F10): unit over the size cap (13 pull requests, cap 12): split it',
    ]);
  });

  test('reads the route, parses it, and prints the lines or the JSON', async () => {
    const calls: string[] = [];
    const client = {
      call: async (route: string) => {
        calls.push(route);
        return report([train()]);
      },
    };
    const out: string[] = [];
    const output = { success: (m: string) => out.push(m), diagnostic: (m: string) => out.push(`! ${m}`) };
    await boardTrains(client as never, output, { json: false });
    expect(out).toEqual(['train-1 (1 of 12 pull requests): merge-F1']);
    out.length = 0;
    await boardTrains(client as never, output, { json: true });
    expect(JSON.parse(out[0] ?? '')).toMatchObject({ trains: [{ id: 'train-1' }] });
    expect(calls).toEqual(['GET /v1/board/work/trains', 'GET /v1/board/work/trains']);
  });

  test('refuses an answer that is not a trains report', async () => {
    const client = { call: async () => ({ trains: 'nope' }) };
    await expect(
      boardTrains(client as never, { success: () => undefined, diagnostic: () => undefined }, { json: false }),
    ).rejects.toThrow();
  });
});
