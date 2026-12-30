/** Pull requests of a task that was joined into another one: they are the other task's now, once. The rest of the watch is in `watcher.test.ts`. */
import { describe, expect, test } from 'bun:test';
import { type PrLink, type Task, type TaskId, workSpecOf } from '../../../contract/index.ts';
import { BoardService } from '../../../daemon/lib/board/index.ts';
import { GitHubWatcher, type GitHubWatcherPorts, UnfiledRefiler } from '../../../daemon/lib/github/index.ts';
import { NOW, PROJECT, world } from '../../support/board.ts';
import { joinWorld, task } from '../../support/merge.ts';
import { triage } from '../work/fixtures.ts';
import { answer, prNode, prUrl, REPO } from './support.ts';

const open = (number: number): PrLink => ({
  ...{ url: prUrl(number), number, repo: REPO, state: 'open', draft: false, checks: 'pending' },
  ...{ mergedAt: null, mergeSha: null, releasedIn: null, polledAt: NOW },
});
const PLAN = ['# Make spec', '', '## Goal', '', 'Ship it.', '', '## Built check', '', 'merged green'].join('\n');
/** A task at work whose green merge builds it. */
const atWork = (id: string, prs: readonly PrLink[], branch: string | null = null): Task =>
  task(id, {
    work: { kind: 'make', stage: 'work', triage: triage(), spec: workSpecOf({ version: 1, markdown: PLAN }) },
    links: { prs: [...prs], branch, commits: [], docs: [] },
  });

const watched = (tasks: readonly Task[], joinedBranches?: GitHubWatcherPorts['joinedBranches']) => {
  const w = joinWorld(tasks);
  const service = new BoardService(world({ store: w.store }));
  const asked: string[] = [];
  const warnings: string[] = [];
  const github: { prs: Record<number, unknown>; branches: (readonly unknown[])[] } = { prs: {}, branches: [] };
  const time = { ms: Date.parse(NOW) };
  const now = () => new Date(time.ms).toISOString();
  const projects = { projects: async () => [{ id: PROJECT, name: 'Garden', path: '/p' }] };
  const copies = { repositoryOf: async () => REPO, branchOf: async () => null };
  const diagnostics = { warn: (message: string) => void warnings.push(message) };
  const watcher = new GitHubWatcher({
    ...{ board: service, copies, projects, diagnostics },
    gh: {
      run: async args => {
        asked.push(args.join(' '));
        return args[1] === 'graphql' ? { kind: 'ok', stdout: answer(github) } : { kind: 'ok', stdout: 'behind\n' };
      },
    },
    sessions: { cwdOf: async () => null },
    transcripts: { tail: async () => ({ kind: 'unresolved' }) },
    nudges: { send: async () => undefined },
    clock: { now, random: () => 0.5 },
    unfiled: new UnfiledRefiler({
      ...{ board: service, projects, copies, diagnostics, clock: { now } },
      sessions: { boardOf: async () => null },
    }),
    joinedBranches: joinedBranches ?? (async () => await w.merges.branches()),
  } as GitHubWatcherPorts);
  const tick = async (): Promise<void> => {
    time.ms += 60 * 60 * 1000;
    await watcher.tick();
  };
  const stages = () => ['F8', 'F2'].map(id => w.get(id).work.stage);
  return { ...w, tick, stages, github, asked, warnings };
};
const merged = (number: number) => prNode(number, { state: 'MERGED', rollup: 'SUCCESS' });
const builds = (of: Task): number => of.history.filter(event => event.type === 'staged' && event.to === 'built').length;

describe('a pull request of a task that was joined', () => {
  test('merges later: the task that goes on is built by it, once, and the old one is not', async () => {
    const w = watched([atWork('F8', [open(1)]), atWork('F2', [])]);
    await w.join('F8', 'F2');
    w.github.prs = { 1: merged(1) };
    await w.tick();
    await w.tick();
    expect(w.stages()).toEqual(['dropped', 'built']);
    expect([builds(w.get('F8')), builds(w.get('F2'))]).toEqual([0, 1]);
  });

  test('merged, and then the join is taken back: it stands on both, each is built by it at most once, and the answer says so', async () => {
    const w = watched([atWork('F8', [open(1)]), atWork('F2', [])]);
    await w.join('F8', 'F2');
    w.github.prs = { 1: merged(1) };
    await w.tick();
    const { left } = await w.undo('F8');
    expect(left).toEqual([`Pull request ${prUrl(1)} merged since: it stands on both tasks, and &F2 is built with it.`]);
    expect(w.stages()).toEqual(['work', 'built']);
    expect(w.get('F8').links.prs[0]?.state).toBe('merged');
    await w.tick();
    await w.tick();
    expect(builds(w.get('F2'))).toBe(1);
    expect(builds(w.get('F8'))).toBeLessThanOrEqual(1);
  });

  test('one that has work of its own open is not built by it', async () => {
    const w = watched([atWork('F8', [open(1)]), atWork('F2', [open(2)])]);
    await w.join('F8', 'F2');
    w.github.prs = { 1: merged(1), 2: prNode(2) };
    await w.tick();
    expect(w.stages()).toEqual(['dropped', 'work']);
  });

  test('opened later from the branch of the old task: it is linked to the one that goes on', async () => {
    const w = watched([atWork('F8', [], 'feat/beds'), atWork('F2', [], 'feat/garden')]);
    await w.join('F8', 'F2');
    w.github.branches = [[], [prNode(7, { head: 'feat/beds' })]];
    await w.tick();
    const numbers = (id: string) => w.get(id).links.prs.map(pr => pr.number);
    expect([numbers('F8'), numbers('F2')]).toEqual([[], [7]]);
    expect(w.asked.some(line => line.includes('feat/beds'))).toBe(true);
    expect(JSON.stringify(w.get('F2').history)).toContain('the branch of &F8, which was joined into it');
  });

  test('a branch everybody shares says nothing, and joins that cannot be read are said once', async () => {
    const shared = watched(
      [atWork('F2', [], 'feat/garden')],
      async () => new Map([['F2' as TaskId, [{ from: 'F8', branch: 'main' }]]]),
    );
    await shared.tick();
    expect(shared.asked.some(line => /headRefName: ?"?main/u.test(line))).toBe(false);
    const broken = watched([atWork('F2', [], 'feat/garden')], async () => await Promise.reject(new Error('busy')));
    await broken.tick();
    await broken.tick();
    expect(broken.warnings).toEqual(['GitHub watcher: the branches of joined tasks could not be read: busy']);
  });
});
