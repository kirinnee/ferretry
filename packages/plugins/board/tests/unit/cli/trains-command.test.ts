import { describe, expect, test } from 'bun:test';
import { boardTrains, trainLines } from '../../../cli/lib/trains-command.ts';
import type { WorkTrain, WorkTrainHeldPr, WorkTrainsReport } from '../../../contract/work-trains.ts';

const project = '11111111-1111-4111-8111-111111111111';
const url = 'https://github.com/o/r/pull/1';
const train = (over: Partial<WorkTrain> = {}): WorkTrain => ({
  id: 'train-1',
  prs: [{ pr: 'o/r#1', url, project, tasks: ['F1'], passed: [] }],
  tasks: ['F1'],
  files: [],
  ...over,
});
const report = (
  trains: readonly WorkTrain[],
  held: readonly WorkTrainHeldPr[] = [],
  unreadable: readonly string[] = [],
): WorkTrainsReport => ({
  at: '2026-12-20T10:00:00.000Z',
  cap: 12,
  unreadable: [...unreadable],
  trains: [...trains],
  held: [...held],
});
const heldBecause = (why: WorkTrainHeldPr['why']): WorkTrainHeldPr => ({
  pr: 'o/r#9',
  url,
  project,
  tasks: ['F9', 'F10'],
  why,
});
const member = (pr: string, because: WorkTrain['prs'][number]['passed'][number]['because']) => ({
  pr,
  url,
  project,
  tasks: ['F2'],
  passed: [{ train: 1, because }],
});

describe('fy board trains', () => {
  test('says when no PR is ready to merge', () => {
    expect(trainLines(report([]))).toEqual(['no trains: no pull request is ready to merge']);
  });

  test('refuses, naming the tasks, when the board holds tasks it cannot read', () => {
    expect(trainLines(report([], [], ['F404', 'F7']))).toEqual([
      'refused: the board has tasks it cannot read (&F404, &F7), and any of them might link a PR: no train is offered',
    ]);
  });

  test('names each train with its PRs in merge order and why a PR did not ride an earlier train', () => {
    const second = train({
      id: 'train-2',
      prs: [
        member('o/r#2', {
          kind: 'waits',
          waits: [{ task: 'F2', on: 'F1', until: 'shipped' }],
          repoWaits: [{ task: 'F2', first: 'https://github.com/o/z/pull/4' }],
        }),
        member('o/r#5', { kind: 'clash', with: 'o/r#1', path: 'a.ts' }),
        member('o/r#6', { kind: 'full', used: 12, cap: 12 }),
      ],
      tasks: ['F2'],
    });
    expect(trainLines(report([train(), second]))).toEqual([
      'train-1 (1 of 12 pull requests): o/r#1',
      'train-2 (3 of 12 pull requests): o/r#2, o/r#5, o/r#6',
      '  o/r#2 not on train-1: the merge gate still holds it: &F2 waits on &F1 (until shipped); &F2: merge https://github.com/o/z/pull/4 first',
      '  o/r#5 not on train-1: it and o/r#1 both claim a.ts',
      '  o/r#6 not on train-1: it holds 12 of 12 pull requests already',
    ]);
  });

  test('says why each held PR rides no train', () => {
    expect(
      trainLines(
        report(
          [],
          [
            heldBecause({ kind: 'building', tasks: ['F9'] }),
            heldBecause({ kind: 'waits', waits: [{ task: 'F9', on: 'F2', until: 'release-after' }], repoWaits: [] }),
            heldBecause({ kind: 'oversize', size: 13, cap: 12 }),
          ],
        ),
      ),
    ).toEqual([
      'held o/r#9 (&F9 -> &F10): not ready to merge yet: &F9',
      'held o/r#9 (&F9 -> &F10): the merge gate holds it: &F9 waits on &F2 (until release-after)',
      'held o/r#9 (&F9 -> &F10): unit over the size cap (13 pull requests, cap 12): split it',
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
    expect(out).toEqual(['train-1 (1 of 12 pull requests): o/r#1']);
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
