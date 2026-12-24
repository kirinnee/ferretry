import { afterAll, describe, expect, test } from 'bun:test';
import { T0 } from '../../../../contract/testing/index.ts';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ProjectRepository, RepoWorktreeListResponse } from '../../../../contract/index.ts';
import type { WorktreeSessionFact } from '../../../../daemon/lib/worktrees/service.ts';
import { worktreeRouteWorld } from '../../../support/daemon/worktree-world.ts';
import { cleanupTempDirectories, setupGit } from '../support/repository.ts';
import type { FerretsService } from '../../../../daemon/lib/ferrets/service.ts';
import { WorktreesFile } from '../../../../contract/index.ts';
import type { ManagedWorktree } from '../../../../daemon/lib/worktrees/types.ts';

afterAll(cleanupTempDirectories);

async function fixture(
  label: string,
  fleet?: FerretsService,
  terminalGuard?: <T>(folder: string, move: () => Promise<T>) => Promise<T>,
) {
  const projects = new Map<string, ProjectRepository>();
  let sessions: readonly WorktreeSessionFact[] | undefined = [];
  let terminals: readonly string[] | undefined = [];
  const options = {
    ferret: true,
    projects,
    sessions: async () => sessions,
    withFerretMove:
      fleet === undefined
        ? undefined
        : async <T>(folder: string, move: () => Promise<T>) => await fleet.withWorktreeMove(folder, move),
  };
  const world = await worktreeRouteWorld(label, async () => terminals, terminalGuard, options);
  const root = world.repository.root;
  projects.set('project-1', { folder: root, commonDirectory: path.join(root, '.git'), worktreeGroup: 'project-1' });
  const target = path.join(root, 'old-checkout');
  await setupGit(root, 'worktree', 'add', '-b', 'feature/move', target);
  expect((await world.call('POST /v1/worktrees/adopt', { body: { path: target } })).status).toBe(200);
  const listing = async () => {
    // Recovery and move offers are the full, configure-authorized path (this fixture supplies ownerStanding).
    const answer = await world.call('GET /v1/worktrees/repo', { query: { project: 'project-1', full: '1' } });
    expect(answer.status).toBe(200);
    return answer.json as RepoWorktreeListResponse;
  };
  const offer = async () => {
    const move = (await listing()).worktrees.find(row => row.path === target)?.move;
    if (move === undefined) throw new Error('the daemon did not describe the move');
    return move;
  };
  const apply = async (move: NonNullable<RepoWorktreeListResponse['worktrees'][number]['move']>, extra = {}) =>
    await world.call('POST /v1/worktrees/move', {
      body: { project: 'project-1', worktreeId: move.worktreeId, reviewedIdentity: move.reviewedIdentity, ...extra },
    });
  return {
    ...world,
    projects,
    root,
    target,
    listing,
    offer,
    apply,
    revokeWriteRoot: () => {
      options.ferret = false;
    },
    restoreWriteRoot: () => {
      options.ferret = true;
    },
    sessions: (value: typeof sessions) => {
      sessions = value;
    },
    terminals: (value: typeof terminals) => {
      terminals = value;
    },
  };
}

function changeRecord(w: Awaited<ReturnType<typeof fixture>>, change: (record: ManagedWorktree) => ManagedWorktree) {
  const state = JSON.parse(w.state.raw(WorktreesFile)!) as { worktrees: ManagedWorktree[] };
  state.worktrees = state.worktrees.map(change);
  w.state.plant(WorktreesFile, JSON.stringify(state));
}

describe('ask-first project worktree move through the daemon handlers and real Git', () => {
  test('a destination parent identity change immediately before Git refuses the move', async () => {
    const w = await fixture('project-move-parent-change');
    const reviewed = await w.offer();
    const realPath = w.io.fileSystem.realPath;
    let reads = 0;
    w.io.fileSystem.realPath = async folder => {
      const real = await realPath(folder);
      return folder === path.dirname(reviewed.destination!) && ++reads === 2 ? `${real}-changed` : real;
    };
    const answer = await w.apply(reviewed);
    expect(answer.status).toBe(409);
    expect(JSON.stringify(answer.json)).toContain('destination parent changed');
    expect(await Bun.file(path.join(w.target, 'README.md')).text()).toBe('# fixture\n');
  });

  test('even a tracked record incorrectly naming the main checkout cannot move it', async () => {
    const w = await fixture('project-move-tracked-main');
    const reviewed = await w.offer();
    changeRecord(w, record => ({ ...record, path: w.root }));
    expect((await w.apply(reviewed)).status).toBe(409);
    expect(await Bun.file(path.join(w.root, 'README.md')).text()).toBe('# fixture\n');
  });

  for (const changed of ['adoption', 'marker', 'removal', 'detached', 'group'] as const)
    test(`refuses changed ${changed} evidence in both the offer and apply`, async () => {
      const w = await fixture(`project-move-evidence-${changed}`);
      const reviewed = await w.offer();
      if (changed === 'adoption')
        changeRecord(w, record => ({
          ...record,
          adoptionIdentity: { ...record.adoptionIdentity!, checkout: '0:0' },
        }));
      if (changed === 'marker') {
        const gitDir = (await setupGit(w.target, 'rev-parse', '--absolute-git-dir')).trim();
        await Bun.write(path.join(gitDir, 'worktree-owner'), 'another-owner');
      }
      if (changed === 'removal') changeRecord(w, record => ({ ...record, removalStartedAt: '2026-11-16T00:00:00Z' }));
      if (changed === 'detached') await setupGit(w.target, 'checkout', '--detach');
      if (changed === 'group')
        w.projects.set('project-1', { folder: w.root, commonDirectory: path.join(w.root, '.git') });
      expect((await w.offer()).reviewedIdentity).toBeUndefined();
      expect((await w.apply(reviewed)).status).toBe(409);
      expect(await Bun.file(path.join(w.target, 'README.md')).text()).toBe('# fixture\n');
    });

  test('a configure-authorized full read reconciles a crash after the move intent without moving any files', async () => {
    const w = await fixture('project-move-intent-crash');
    const reviewed = await w.offer();
    w.state.armCrash();
    await expect(w.apply(reviewed)).rejects.toThrow('simulated crash');
    w.state.revive();
    expect(await Bun.file(path.join(w.target, 'README.md')).text()).toBe('# fixture\n');
    expect((await w.offer()).reviewedIdentity).toBeDefined();
    expect((await w.apply(await w.offer())).status).toBe(200);
  });

  test('a listing changes nothing; a confirmed clean adopted checkout moves with byte-identical Git state', async () => {
    const w = await fixture('project-move-clean');
    const before = await Promise.all([
      setupGit(w.target, 'status', '--porcelain=v1', '-z'),
      setupGit(w.target, 'show-ref'),
      readFile(path.join((await setupGit(w.target, 'rev-parse', '--absolute-git-dir')).trim(), 'HEAD'), 'utf8'),
    ]);
    const move = await w.offer();
    expect(move.reason).toBeUndefined();
    expect(move.destination).toStartWith(path.join(w.io.managedRoot, 'project-1'));
    expect(await Bun.file(path.join(w.target, '.git')).exists()).toBe(true);
    expect((await w.apply(move)).status).toBe(200);
    expect(await Bun.file(path.join(w.target, '.git')).exists()).toBe(false);
    expect((await w.apply(move)).status).toBe(409);
    expect(
      await Promise.all([
        setupGit(move.destination!, 'status', '--porcelain=v1', '-z'),
        setupGit(move.destination!, 'show-ref'),
        readFile(
          path.join((await setupGit(move.destination!, 'rev-parse', '--absolute-git-dir')).trim(), 'HEAD'),
          'utf8',
        ),
      ]),
    ).toEqual(before);
    const moved = (await w.listing()).worktrees.find(row => row.path === move.destination);
    expect(moved?.tracked).toBe('adopted');
    expect(moved?.move?.reason).toContain('already');
  });

  test('ignored files and stopped ferrets survive a move', async () => {
    const w = await fixture('project-move-ignored');
    await Bun.write(path.join(w.root, '.git/info/exclude'), 'cache/\n');
    await Bun.write(path.join(w.target, 'cache/keep.txt'), 'ignored data kept\n');
    w.sessions([{ id: 'stopped', cwd: w.target, status: 'stopped', finishedAt: '2026-11-16T00:00:00Z' }]);
    const move = await w.offer();
    expect((await w.apply(move)).status).toBe(200);
    expect(await Bun.file(path.join(move.destination!, 'cache/keep.txt')).text()).toBe('ignored data kept\n');
  });

  test('refuses main, unknown ids and any client-supplied path', async () => {
    const w = await fixture('project-move-input');
    const main = (await w.listing()).worktrees.find(row => row.main)!;
    expect(main.move?.reason).toContain('main checkout');
    const move = await w.offer();
    expect((await w.apply({ ...move, worktreeId: main.move!.worktreeId })).status).toBe(409);
    for (const extra of [{ path: w.root }, { destination: '/tmp/client-chosen' }, { worktreeId: 'unknown' }])
      expect((await w.apply(move, extra)).status).not.toBe(200);
    expect(await Bun.file(path.join(w.root, '.git/HEAD')).exists()).toBe(true);
  });
});

test('a retained-trash row cannot be offered or confirmed as a linked-checkout move', async () => {
  const w = await fixture('project-move-retained-trash');
  const offer = await w.offer();
  changeRecord(w, row => ({
    ...row,
    trash: {
      phase: 'held',
      trashedAt: T0,
      head: row.initialHead,
      identity: { checkout: '1:2', gitDirectory: '1:3', commonDirectory: '1:4' },
    },
  }));
  expect((await w.offer()).reason).toMatch(/trash/i);
  expect((await w.apply(offer)).status).toBe(409);
  expect(await w.io!.fileSystem.type(w.target)).toBe('directory');
});
