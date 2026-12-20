/** Join is a read of real board.sqlite rows, including persisted claim waits; no proposed impact is written. */
import { afterEach, describe, expect, test } from 'bun:test';
import { workSpecOf, type Task, type TaskId } from '../../../contract/index.ts';
import { workJoinRead } from '../../../daemon/work-join-wiring.ts';
import { workJoinRoutes } from '../../../daemon/routes/work-join.ts';
import { boardDbRig, type BoardDbRig } from '../../support/board-db-rig.ts';
import { OTHER_PROJECT, FakeLanes, MACHINE } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';
import { triage } from '../../unit/work/fixtures.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});
const named = (id: string, over: Partial<Task> = {}): Task =>
  workTask(
    { triage: triage(), spec: workSpecOf({ version: 1, markdown: '## Goal\nThe shaped goal\n' }) },
    { id, files: ['src/a.ts'], ...over },
  );

describe('the join read on board.sqlite', () => {
  test('should read stored file claims, list running replacements and leave the database unchanged', async () => {
    const rig = await boardDbRig();
    rigs.push(rig);
    for (const task of [named('F1', { assignee: 'worker' }), named('F3'), named('F4', { projectId: OTHER_PROJECT })]) {
      await rig.store.write(task.id as TaskId, async () => ({ task, result: null }));
    }
    const version = await rig.store.version();
    const reader = workJoinRead({
      store: rig.store,
      lanes: new FakeLanes(),
      machineId: () => MACHINE,
      running: async () => new Set(['worker']),
      now: () => '2026-12-20T10:00:00.000Z',
    });
    const preview = await reader.read('F3');
    expect(preview.clashes).toEqual([{ task: 'F3', on: 'F1', ours: 'src/a.ts', theirs: 'src/a.ts' }]);
    expect(preview.waits).toEqual([{ task: 'F3', on: 'F1', reason: 'file' }]);
    const route = workJoinRoutes(reader)['GET /v1/board/work/join/:taskId'];
    const response = await route({
      params: new Map([['taskId', 'F3']]),
      request: { query: new Map([['replaces', ['F1']]]) },
    } as never);
    const report = JSON.parse(String((response as { body: string }).body));
    expect(report.invalidations[0]).toMatchObject({ task: 'F1', by: 'F3', running: true });
    expect(report.approval).toBe('owner');
    expect(await rig.store.version()).toBe(version);
    expect((await rig.store.get('F1'))?.work?.stage).toBe('work');
    expect((await reader.read('F99')).refused).toEqual([{ task: 'F99', reason: 'missing' }]);
  });
  test('should report canonical merge-group train moves through the actual SQLite snapshot and W3 adapter', async () => {
    const rig = await boardDbRig();
    rigs.push(rig);
    const task = named('F3', {
      links: {
        branch: 'work/join',
        commits: [],
        docs: [],
        prs: [
          {
            url: 'https://github.com/example/work/pull/3',
            repo: 'example/work',
            number: 3,
            state: 'open',
            draft: false,
            checks: 'passing',
            mergedAt: null,
            mergeSha: null,
            releasedIn: null,
            polledAt: '2026-12-20T09:00:00.000Z',
          },
        ],
      },
    });
    await rig.store.write('F3', async () => ({ task, result: null }));
    const version = await rig.store.version();
    const report = await workJoinRead({
      store: rig.store,
      lanes: new FakeLanes(),
      machineId: () => MACHINE,
      running: async () => new Set(),
      now: () => '2026-12-20T10:00:00.000Z',
    }).read('F3');
    expect(report.trains).toEqual([{ group: 'merge-F3', before: null, after: 'train-1' }]);
    expect(await rig.store.version()).toBe(version);
  });
});
