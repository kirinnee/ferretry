/** A task that failed lies in a closed lane, which no read of the open tasks has: the real store has to hand it to the watch all the same. */
import { afterEach, describe, expect, it } from 'bun:test';
import { type Task, type TaskId, workLaneOfTask } from '../../../contract/index.ts';
import { BoardService } from '../../../daemon/lib/board/index.ts';
import { GitHubWatcher, UnfiledRefiler } from '../../../daemon/lib/github/index.ts';
import { NOW, world } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { linkTo, REPOSITORY, withPulls } from '../../support/pull-flow.ts';
import { pullWorld } from '../../support/pulls.ts';
import { answer, prNode } from '../../unit/github/support.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

const failed = (id: string, over: Partial<Task> = {}): Task => {
  const task = withPulls([7], { id: id as TaskId });
  const work = { ...task.work, stage: 'failed' as const };
  return { ...task, work, laneId: workLaneOfTask({ work, assignee: task.assignee }), ...over };
};
const open = async (tasks: readonly Task[]): Promise<BoardDbRig> => {
  const rig = await boardDbRig();
  rigs.push(rig);
  for (const task of tasks) await rig.store.write(task.id, async () => ({ task, result: null }));
  return rig;
};

describe('a task that failed with a pull request open', () => {
  it('should be handed out by its own read, and no other task', async () => {
    const ended = failed('F2');
    const merged = linkTo(7, { state: 'merged', mergedAt: NOW, mergeSha: 'a'.repeat(40) });
    const rig = await open([
      failed('F1'),
      { ...ended, links: { ...ended.links, prs: [merged] } },
      failed('F3', { dropped: { at: NOW, reason: 'no' } }),
      withPulls([7], { id: 'F4' as TaskId }),
    ]);
    expect((await rig.store.read('open')).cards.map(task => task.id)).toEqual(['F4' as TaskId]);
    expect((await rig.store.failedWithPulls()).map(task => task.id)).toEqual(['F1' as TaskId]);
  });

  it.each([
    ['MERGED', '&F1 merged'],
    ['CLOSED', '&F1 closed'],
  ] as const)('should tell its lead that it is %s, and nothing of red checks before', async (state, told) => {
    const rig = await open([failed('F1')]);
    const time = { ms: Date.parse(NOW) };
    const now = (): string => new Date(time.ms).toISOString();
    const board = new BoardService(world({ store: rig.store as never }));
    const pulls = pullWorld({ now, began: NOW, tasks: async ids => await rig.store.many(ids) });
    const hub = { pr: prNode(7, { repo: REPOSITORY, rollup: 'FAILURE' }) };
    const projects = { projects: async () => [] };
    const copies = { repositoryOf: async () => null, branchOf: async () => null };
    const diagnostics = { warn: (message: string) => void pulls.warnings.push(message) };
    const watcher = new GitHubWatcher({
      ...{ board, projects, copies, diagnostics, pulls: pulls.looks },
      failedTasks: async () => await rig.store.failedWithPulls(),
      gh: { run: async () => ({ kind: 'ok', stdout: answer({ prs: { 7: hub.pr } }) }) },
      sessions: { cwdOf: async () => null },
      transcripts: { tail: async () => ({ kind: 'unresolved' }) },
      clock: { now, random: () => 0.5 },
      unfiled: new UnfiledRefiler({
        ...{ board, projects, copies, diagnostics, clock: { now } },
        sessions: { boardOf: async () => null },
      }),
    });
    const look = async (): Promise<void> => {
      time.ms += 11 * 60_000;
      await watcher.tick();
    };
    await look();
    await look();
    expect(pulls.notices.told).toEqual([]);
    hub.pr = prNode(7, { repo: REPOSITORY, state });
    await look();
    await look();
    await look();
    expect(pulls.warnings).toEqual([]);
    expect(pulls.notices.states).toEqual([told]);
    expect(pulls.notices.open).toEqual([told]);
  });
});
