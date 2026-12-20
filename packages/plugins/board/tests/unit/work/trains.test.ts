import { describe, expect, test } from 'bun:test';
import type { WorkPrKey } from '../../../contract/work-trains.ts';
import { composeTrains, type GateVerdict, type TrainBoard, type TrainPr } from '../../../daemon/lib/work/trains.ts';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const key = (n: number): WorkPrKey => `o/r#${String(n)}` as WorkPrKey;
const pr = (n: number, over: Partial<TrainPr> = {}): TrainPr => ({
  key: key(n),
  url: `https://github.com/o/r/pull/${String(n)}`,
  project: PROJECT,
  tasks: [`F${String(n)}`],
  claims: [{ project: PROJECT, path: `src/f${String(n)}.ts` }],
  ...over,
});
const FREE: GateVerdict = { waits: [], repoWaits: [] };
const wait = (task: string, on: string, until = 'shipped'): GateVerdict => ({
  waits: [{ task, on, until }],
  repoWaits: [],
});

/** A board that answers by rule: `rule(pr, merged)` is the gate's verdict once the PRs in `merged` are planned. */
const board = (
  rule: (pr: WorkPrKey, merged: ReadonlySet<WorkPrKey>) => GateVerdict,
): TrainBoard & { planned: WorkPrKey[] } => {
  const merged = new Set<WorkPrKey>();
  const planned: WorkPrKey[] = [];
  return {
    planned,
    verdict: at => rule(at, merged),
    planMerge: async at => {
      merged.add(at);
      planned.push(at);
    },
  };
};
const free = board(() => FREE);
/** F1's PR waits on PR 2 until it merges (the merge frees the wait). */
const after = (waiter: number, first: number) =>
  board((at, merged) =>
    at === key(waiter) && !merged.has(key(first)) ? wait(`F${String(waiter)}`, `F${String(first)}`) : FREE,
  );
const ids = (plan: Awaited<ReturnType<typeof composeTrains>>) =>
  plan.trains.map(train => train.prs.map(each => each.pr));

describe('composeTrains', () => {
  test('puts PRs the gate passes on one train, in task order whatever order they are handed over', async () => {
    const plan = await composeTrains(
      [pr(20), pr(3), pr(100)],
      board(() => FREE),
      12,
    );
    expect(ids(plan)).toEqual([['o/r#3', 'o/r#20', 'o/r#100']]);
    expect(plan.trains[0]).toMatchObject({ id: 'train-1', tasks: ['F3', 'F20', 'F100'] });
    expect(plan.trains[0]?.files).toEqual(['src/f100.ts', 'src/f20.ts', 'src/f3.ts']);
    expect(plan.held).toEqual([]);
  });

  test('says nothing when there is no PR', async () => {
    expect(await composeTrains([], free, 12)).toEqual({ trains: [], held: [] });
  });

  test('a PR whose wait a planned merge frees rides AFTER it, on the same train', async () => {
    const waiting = after(1, 2);
    const plan = await composeTrains([pr(1), pr(2)], waiting, 12);
    expect(ids(plan)).toEqual([['o/r#2', 'o/r#1']]);
    expect(waiting.planned).toEqual([key(2), key(1)]);
    expect(plan.trains[0]?.prs.map(each => each.passed)).toEqual([[], []]);
  });

  test("a wait no merge frees holds the PR, with the gate's own words", async () => {
    const stuck = board(at =>
      at === key(1)
        ? {
            waits: [{ task: 'F1', on: 'F9', until: 'proven-after' }],
            repoWaits: [{ task: 'F1', first: 'https://github.com/o/z/pull/4' }],
          }
        : FREE,
    );
    const plan = await composeTrains([pr(1), pr(2)], stuck, 12);
    expect(ids(plan)).toEqual([['o/r#2']]);
    expect(plan.held).toEqual([
      {
        pr: 'o/r#1',
        url: 'https://github.com/o/r/pull/1',
        project: PROJECT,
        tasks: ['F1'],
        why: {
          kind: 'waits',
          waits: [{ task: 'F1', on: 'F9', until: 'proven-after' }],
          repoWaits: [{ task: 'F1', first: 'https://github.com/o/z/pull/4' }],
        },
      },
    ]);
  });

  test('two PRs that claim one file of one project never share a train; one of another project does', async () => {
    const claims = (project: string) => [{ project, path: 'docs/a.md' }];
    const split = await composeTrains(
      [pr(1, { claims: [{ project: PROJECT, path: 'docs' }] }), pr(2, { claims: claims(PROJECT) }), pr(3)],
      free,
      12,
    );
    expect(ids(split)).toEqual([['o/r#1', 'o/r#3'], ['o/r#2']]);
    expect(split.trains[1]?.prs[0]?.passed).toEqual([
      { train: 1, because: { kind: 'clash', with: 'o/r#1', path: 'docs/a.md' } },
    ]);
    const apart = await composeTrains(
      [pr(1, { claims: [{ project: PROJECT, path: 'docs' }] }), pr(2, { claims: claims(OTHER) })],
      free,
      12,
    );
    expect(ids(apart)).toEqual([['o/r#1', 'o/r#2']]);
  });

  test('each claim is compared with the project that owns it, even inside one PR that spans two projects', async () => {
    const mixed = pr(1, {
      claims: [
        { project: PROJECT, path: 'a.ts' },
        { project: OTHER, path: 'same.ts' },
      ],
    });
    const other = pr(3, { claims: [{ project: OTHER, path: 'same.ts' }] });
    expect(ids(await composeTrains([mixed, other], free, 12))).toEqual([['o/r#1'], ['o/r#3']]);
    const apart = pr(3, { claims: [{ project: PROJECT, path: 'same.ts' }] });
    expect(ids(await composeTrains([mixed, apart], free, 12))).toEqual([['o/r#1', 'o/r#3']]);
  });

  test('counts the cap in PRs: a train that is full starts the next, and says so', async () => {
    const plan = await composeTrains([pr(1), pr(2), pr(3)], free, 2);
    expect(ids(plan)).toEqual([['o/r#1', 'o/r#2'], ['o/r#3']]);
    expect(plan.trains[1]?.prs[0]?.passed).toEqual([{ train: 1, because: { kind: 'full', used: 2, cap: 2 } }]);
  });

  test('says why a PR passed a train: the gate still held it, or a clash, after that train was planned', async () => {
    const claims = [{ project: PROJECT, path: 'x' }];
    const plan = await composeTrains([pr(1), pr(2, { claims }), pr(3, { claims })], after(1, 3), 12);
    expect(ids(plan)).toEqual([['o/r#2'], ['o/r#3', 'o/r#1']]);
    expect(plan.trains[1]?.prs.map(each => each.passed)).toEqual([
      [{ train: 1, because: { kind: 'clash', with: 'o/r#2', path: 'x' } }],
      [{ train: 1, because: { kind: 'waits', waits: [{ task: 'F1', on: 'F3', until: 'shipped' }], repoWaits: [] } }],
    ]);
  });

  test('a PR held before the board is asked (not ready, over the cap) rides nothing and the board is never told of it', async () => {
    const asked = board(() => FREE);
    const plan = await composeTrains(
      [
        pr(1, { held: { kind: 'building', tasks: ['F1'] } }),
        pr(2, { held: { kind: 'oversize', size: 13, cap: 12 } }),
        pr(3),
      ],
      asked,
      12,
    );
    expect(ids(plan)).toEqual([['o/r#3']]);
    expect(asked.planned).toEqual([key(3)]);
    expect(plan.held.map(each => each.why)).toEqual([
      { kind: 'building', tasks: ['F1'] },
      { kind: 'oversize', size: 13, cap: 12 },
    ]);
  });

  test('a PR that waits for one that is never planned stays held, and a PR passed for a wait later rides', async () => {
    const waiting = board((at, merged) =>
      at === key(1) && !merged.has(key(2)) ? wait('F1', 'F2') : at === key(2) ? wait('F2', 'F9', 'decision') : FREE,
    );
    const plan = await composeTrains([pr(1), pr(2)], waiting, 12);
    expect(plan.trains).toEqual([]);
    expect(plan.held.map(each => each.pr)).toEqual(['o/r#1', 'o/r#2']);
  });

  test('tasks of one number are ordered by the kind letter, and a task of two PRs is listed once on a train', async () => {
    const plan = await composeTrains([pr(5, { tasks: ['F5'], key: key(5) }), pr(6, { tasks: ['B5', 'F5'] })], free, 12);
    expect(plan.trains[0]?.tasks).toEqual(['B5', 'F5']);
    expect(ids(plan)).toEqual([['o/r#6', 'o/r#5']]);
  });

  test('answers the same for any order of the PRs it is handed', async () => {
    const prs = [
      pr(1),
      pr(2, { claims: [{ project: PROJECT, path: 'x' }] }),
      pr(3, { claims: [{ project: PROJECT, path: 'x' }] }),
      pr(4),
    ];
    expect(
      await composeTrains(
        [...prs].reverse(),
        board(() => FREE),
        12,
      ),
    ).toEqual(
      await composeTrains(
        prs,
        board(() => FREE),
        12,
      ),
    );
  });
});
