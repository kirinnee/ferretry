import { afterAll, describe, expect, test } from 'bun:test';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import type { ProjectRepository, RepoWorktreeListResponse } from '../../../../contract/index.ts';
import type { WorktreeSessionFact } from '../../../../daemon/lib/worktrees/service.ts';
import { worktreeRouteWorld } from '../../../support/daemon/worktree-world.ts';
import { cleanupTempDirectories, setupGit } from '../support/repository.ts';
import type { FerretsService } from '../../../../daemon/lib/ferrets/service.ts';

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

describe('ask-first project worktree move through the daemon handlers and real Git', () => {
  test('the terminal exclusion stays held through the mutating Git process', async () => {
    let held = false;
    const w = await fixture('project-move-terminal-exclusion', undefined, async (_folder, move) => {
      held = true;
      try {
        return await move();
      } finally {
        held = false;
      }
    });
    const reviewed = await w.offer();
    const run = w.io.git.runBytes;
    let checked = false;
    w.io.git.runBytes = async (program, args, options) => {
      if (args.includes('move')) {
        expect(held).toBe(true);
        checked = true;
      }
      return await run(program, args, options);
    };
    expect((await w.apply(reviewed)).status).toBe(200);
    expect(checked).toBe(true);
    expect(held).toBe(false);
  });

  test('refuses the registered project folder itself, including at apply after registration changes', async () => {
    const w = await fixture('project-move-registered-folder');
    const reviewed = await w.offer();
    w.projects.set('project-1', {
      folder: w.target,
      commonDirectory: path.join(w.root, '.git'),
      worktreeGroup: 'project-1',
    });
    expect((await w.offer()).reason).toContain('registered project folder');
    expect((await w.apply(reviewed)).status).toBe(409);
    expect(await Bun.file(path.join(w.target, 'README.md')).text()).toBe('# fixture\n');
  });

  test('a checkout whose Git link is gone (Git calls it prunable) is refused at apply, never moved', async () => {
    const w = await fixture('project-move-unlisted');
    const reviewed = await w.offer();
    await rm(path.join(w.target, '.git'));
    const refused = await w.apply(reviewed);
    expect(refused.status).toBe(409);
    expect(JSON.stringify(refused.json)).toContain('only an existing linked worktree can move');
    expect(await Bun.file(path.join(w.target, 'README.md')).text()).toBe('# fixture\n');
  });

  for (const kind of [
    'dirty',
    'untracked',
    'locked',
    'live-ferret',
    'live-terminal',
    'unknown-ferrets',
    'unknown-terminals',
  ] as const)
    test(`rechecks ${kind} at apply, keeps the original checkout and explains the absent offer`, async () => {
      const w = await fixture(`project-move-${kind}`);
      const reviewed = await w.offer();
      if (kind === 'dirty') await Bun.write(path.join(w.target, 'README.md'), 'uncommitted work\n');
      if (kind === 'untracked') await Bun.write(path.join(w.target, 'keep.txt'), 'untracked work\n');
      if (kind === 'locked') await setupGit(w.root, 'worktree', 'lock', w.target);
      if (kind === 'live-ferret')
        w.sessions([{ id: 'working', cwd: path.join(w.target, 'nested'), status: 'running', activity: 'working' }]);
      if (kind === 'live-terminal') w.terminals([path.join(w.target, 'nested')]);
      if (kind === 'unknown-ferrets') w.sessions(undefined);
      if (kind === 'unknown-terminals') w.terminals(undefined);
      expect((await w.apply(reviewed)).status).toBe(409);
      expect((await w.offer()).reason).toBeTruthy();
      expect((await w.offer()).reviewedIdentity).toBeUndefined();
      expect(await Bun.file(path.join(w.target, '.git')).exists()).toBe(true);
    });

  test('refuses a stale reviewed checkout after a new commit', async () => {
    const w = await fixture('project-move-stale');
    const reviewed = await w.offer();
    await Bun.write(path.join(w.target, 'README.md'), 'new work\n');
    await setupGit(w.target, 'commit', '-am', 'feat: changed after review');
    expect((await w.apply(reviewed)).status).toBe(409);
    expect(await Bun.file(path.join(w.target, 'README.md')).text()).toBe('new work\n');
  });
});
