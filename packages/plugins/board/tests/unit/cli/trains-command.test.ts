import { describe, expect, test } from 'bun:test';
import { boardTrains, trainLines } from '../../../cli/lib/trains-command.ts';
import type { WorkTrain, WorkTrainHeldUnit, WorkTrainsReport } from '../../../contract/work-trains.ts';

const project = '11111111-1111-4111-8111-111111111111';
const train = (over: Partial<WorkTrain> = {}): WorkTrain => ({
  id: 'train-1',
  units: [{ unit: 'unit-F1', project, tasks: ['F1'], passed: [] }],
  tasks: ['F1'],
  files: [],
  ...over,
});
const report = (trains: readonly WorkTrain[], held: readonly WorkTrainHeldUnit[] = []): WorkTrainsReport => ({
  at: '2026-12-20T10:00:00.000Z',
  cap: 12,
  trains: [...trains],
  held: [...held],
});
const heldBecause = (why: WorkTrainHeldUnit['why']): WorkTrainHeldUnit => ({
  unit: 'unit-F9',
  project,
  tasks: ['F9', 'F10'],
  why,
});

describe('fy board trains', () => {
  test('says when no unit is ready or running', () => {
    expect(trainLines(report([]))).toEqual(['no trains: no unit is ready or running']);
  });

  test('names each train with its units in merge order and why a unit did not ride an earlier train', () => {
    const second = train({
      id: 'train-2',
      units: [
        {
          unit: 'unit-F2',
          project,
          tasks: ['F2', 'F3'],
          passed: [{ train: 1, because: { kind: 'waits', on: 'unit-F1' } }],
        },
        {
          unit: 'unit-F4',
          project,
          tasks: ['F4'],
          passed: [{ train: 1, because: { kind: 'stacked', on: 'unit-F2' } }],
        },
        {
          unit: 'unit-F5',
          project,
          tasks: ['F5'],
          passed: [{ train: 1, because: { kind: 'clash', with: 'unit-F1', path: 'a.ts' } }],
        },
        {
          unit: 'unit-F6',
          project,
          tasks: ['F6'],
          passed: [{ train: 1, because: { kind: 'full', used: 12, cap: 12 } }],
        },
      ],
      tasks: ['F2', 'F3', 'F4', 'F5', 'F6'],
    });
    expect(trainLines(report([train(), second]))).toEqual([
      'train-1 (1 of 12 tasks): unit-F1',
      'train-2 (5 of 12 tasks): unit-F2, unit-F4, unit-F5, unit-F6',
      '  unit-F2 not on train-1: it waits for unit-F1',
      '  unit-F4 not on train-1: it is stacked on unit-F2, which rides later',
      '  unit-F5 not on train-1: it and unit-F1 both claim a.ts',
      '  unit-F6 not on train-1: it holds 12 of 12 tasks already',
    ]);
  });

  test('says why each held unit rides no train', () => {
    expect(
      trainLines(
        report(
          [],
          [
            heldBecause({ kind: 'building', tasks: ['F9'] }),
            heldBecause({ kind: 'open-wait', task: 'F9', on: 'F2' }),
            heldBecause({ kind: 'behind', on: 'unit-F3' }),
            heldBecause({ kind: 'cycle', tasks: ['F9', 'F10'] }),
          ],
        ),
      ),
    ).toEqual([
      'held unit-F9 (&F9 -> &F10): not ready to merge yet: &F9',
      'held unit-F9 (&F9 -> &F10): &F9 waits for &F2, which is in no unit that rides and has not finished',
      'held unit-F9 (&F9 -> &F10): it waits for unit-F3, which is held',
      'held unit-F9 (&F9 -> &F10): waits go in a circle through &F9, &F10',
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
    expect(out).toEqual(['train-1 (1 of 12 tasks): unit-F1']);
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
