/** The actual SQLite snapshot and async W3 read; the database version must never change during previews. */
import { afterEach, describe, expect, test } from 'bun:test';
import type { RoundRole, Task } from '../../../contract/index.ts';
import { BoardService } from '../../../daemon/lib/board/service.ts';
import { workJoinRead } from '../../../daemon/work-join-wiring.ts';
import { workJoinRoutes } from '../../../daemon/routes/work-join.ts';
import { boardDbRig, type BoardDbRig } from '../../support/board-db-rig.ts';
import { OTHER_PROJECT, FakeLanes, MACHINE, PROJECT, oldQuickLanes, world } from '../../support/board.ts';
import { JOIN_AT, joinTask, joinGreen } from '../../support/join.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});
async function stored(tasks: readonly Task[], roles: readonly RoundRole[] = []) {
  const rig = await boardDbRig();
  rigs.push(rig);
  for (const task of tasks) await rig.store.write(task.id, async () => ({ task, result: null }));
  const lanes = new FakeLanes(new Map([[PROJECT, oldQuickLanes()]]));
  const service = new BoardService({ ...world({ lanes }), store: rig.store });
  const reader = workJoinRead({
    store: rig.store,
    lanes,
    machineId: () => MACHINE,
    now: () => JOIN_AT,
    running: async () => new Set(['worker', 'round-reviewer']),
    roundRoles: () => [{ liveRoles: async live => roles.filter(row => live.has(row.ferret)) }],
    standing: (caller, task) => service.standing(caller, task),
  });
  return { rig, reader };
}

describe('join preview over real board.sqlite', () => {
  test('R5: verified lead HTTP mark replaces disjoint work and preserves the source with zero writes', async () => {
    const { rig, reader } = await stored([
      joinTask('F1', {}, { files: ['old'], assignee: 'worker' }),
      joinTask('F3', {}, { files: ['new'] }),
    ]);
    const version = await rig.store.version();
    const route = workJoinRoutes(reader)['GET /v1/board/work/join/:taskId'];
    const response = await route({
      params: new Map([['taskId', 'F3']]),
      request: {
        query: new Map([
          ['replaces', ['F1']],
          ['source', ['owner']],
        ]),
      },
      credential: { tokenClass: 'ferret', ferret: 'lead' },
    } as never);
    const report = JSON.parse(String((response as { body: string }).body));
    expect(report.invalidations[0]).toMatchObject({ task: 'F1', by: 'F3', source: 'lead', running: true });
    expect(report.approval).toBe('owner');
    // Let the real worker answer before entering Bun's rejection matcher, which otherwise stalls its reply.
    const refusal: unknown = await reader.read('F3', ['F1'], 'new goal', { kind: 'ferret', ferret: 'stranger' }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(refusal).toMatchObject({ code: 'forbidden' });
    expect(await rig.store.version()).toBe(version);
    expect((await rig.store.get('F1'))?.work?.stage).toBe('work');
    expect((await reader.read('F99')).refused).toEqual([{ task: 'F99', reason: 'missing' }]);
  });
  test('R1: blocked approved spec and closed legacy child preview before any start', async () => {
    const { rig, reader } = await stored([
      joinTask('F1'),
      joinTask('F3', { stage: 'spec' }, { dependsOn: [{ task: { id: 'F1' }, until: 'shipped' }] }),
      joinTask('F4', {}, { work: undefined, laneId: 'closed', parent: { id: 'F3' } }),
    ]);
    const version = await rig.store.version();
    const report = await reader.read('F3');
    expect(report.refused).toEqual([]);
    expect(report.units.flatMap(unit => unit.tasks)).toContain('F3');
    expect(report.waits).toEqual([{ task: 'F3', on: 'F1', reason: 'dependency' }]);
    expect((await rig.store.get('F3'))?.work?.stage).toBe('spec');
    expect(await rig.store.version()).toBe(version);
  });
  test('R2: canonical file-cycle refusal includes the spec-stage task outside W2 units', async () => {
    const { rig, reader } = await stored([
      joinTask('F1', {}, { dependsOn: [{ task: { id: 'F2' }, until: 'shipped' }] }),
      joinTask('F2', { stage: 'spec' }, { files: [], dependsOn: [{ task: { id: 'F3' }, until: 'shipped' }] }),
      joinTask('F3'),
    ]);
    const version = await rig.store.version();
    const report = await reader.read('F3');
    expect(report.refused[0]?.message).toContain('&F3 -> &F1 -> &F2 -> &F3');
    expect(report.waits).toEqual([]);
    expect(await rig.store.version()).toBe(version);
  });
  test('R3: legacy active PR claimant queues the incoming file claim', async () => {
    const { rig, reader } = await stored([joinGreen('F1', { work: undefined, laneId: 'doing' }), joinTask('F3')]);
    const version = await rig.store.version();
    expect((await reader.read('F3')).waits).toEqual([{ task: 'F3', on: 'F1', reason: 'file' }]);
    expect(await rig.store.version()).toBe(version);
  });
  test.each([false, true])(
    'R4: canonical W3 holds a converged release in either persisted row order (reverse=%s)',
    async reverse => {
      const rows = [
        { task: { id: 'F3' }, until: 'shipped' },
        { task: { id: 'F1' }, until: 'released' },
      ];
      const { rig, reader } = await stored([
        joinGreen('F1'),
        joinGreen('F2', { projectId: OTHER_PROJECT, files: ['other'], dependsOn: reverse ? rows.reverse() : rows }),
        joinGreen('F3'),
      ]);
      const version = await rig.store.version();
      const report = await reader.read('F3', ['F1'], 'new goal', { kind: 'ferret', ferret: 'lead' });
      expect(report.refused).toEqual([]);
      expect(report.trains.some(move => move.pr === 'example/work#2' && move.after !== null)).toBe(false);
      expect(report.trains).toContainEqual({
        pr: 'example/work#3',
        url: 'https://github.com/example/work/pull/3',
        before: null,
        after: 'train-1',
      });
      expect(await rig.store.version()).toBe(version);
      expect((await rig.store.get('F2'))?.dependsOn).toEqual(rows);
    },
  );
  test('reports per-PR train moves through the actual SQLite snapshot', async () => {
    const { rig, reader } = await stored([joinGreen('F3')]);
    const version = await rig.store.version();
    expect((await reader.read('F3')).trains).toEqual([
      { pr: 'example/work#3', url: 'https://github.com/example/work/pull/3', before: null, after: 'train-1' },
    ]);
    expect(await rig.store.version()).toBe(version);
  });
});

test('r2 R4: a live round role on an unassigned SQLite unit requires owner approval, without writes', async () => {
  const { rig, reader } = await stored(
    [joinTask('F1'), joinTask('F3')],
    [{ task: 'F1', ferret: 'round-reviewer', project: PROJECT }],
  );
  const version = await rig.store.version();
  const report = await reader.read('F3', ['F1'], 'new goal', { kind: 'ferret', ferret: 'lead' });
  expect(report.invalidations[0]).toMatchObject({ task: 'F1', running: true });
  expect(report.approval).toBe('owner');
  expect((await rig.store.get('F1'))?.assignee).toBeNull();
  expect(await rig.store.version()).toBe(version);
});

test.each([false, true])(
  'r2 R1: released plus conflict retains the release gate on SQLite (reverse=%s)',
  async reverse => {
    const rows = [
      { task: { id: 'F1' }, until: 'released' },
      { task: { id: 'F3' }, until: 'conflict' },
    ];
    const { rig, reader } = await stored([
      joinGreen('F1'),
      joinGreen('F2', { projectId: OTHER_PROJECT, files: ['other'], dependsOn: reverse ? rows.reverse() : rows }),
      joinGreen('F3'),
    ]);
    const version = await rig.store.version();
    const report = await reader.read('F3', ['F1'], 'new goal', { kind: 'ferret', ferret: 'lead' });
    expect(report.refused).toEqual([]);
    expect(report.trains.some(move => move.pr === 'example/work#2' && move.after !== null)).toBe(false);
    expect(report.trains).toContainEqual({
      pr: 'example/work#3',
      url: 'https://github.com/example/work/pull/3',
      before: null,
      after: 'train-1',
    });
    expect((await rig.store.get('F2'))?.dependsOn).toEqual(rows);
    expect(await rig.store.version()).toBe(version);
  },
);
