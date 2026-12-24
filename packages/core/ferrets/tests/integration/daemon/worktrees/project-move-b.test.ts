import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, rename } from 'node:fs/promises';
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
  test('a newly committed HEAD between the two inspections invalidates confirmation', async () => {
    const w = await fixture('project-move-mid-commit');
    const reviewed = await w.offer();
    const run = w.io.git.runBytes;
    let statuses = 0;
    w.io.git.runBytes = async (program, args, options) => {
      const result = await run(program, args, options);
      if (args.includes('status') && ++statuses === 1)
        await setupGit(w.target, 'commit', '--allow-empty', '-m', 'feat: new work after inspection');
      return result;
    };
    const answer = await w.apply(reviewed);
    expect(answer.status).toBe(409);
    expect(JSON.stringify(answer.json)).toContain('reviewed checkout changed');
    expect(await Bun.file(path.join(w.target, 'README.md')).text()).toBe('# fixture\n');
  });

  for (const changed of ['identity', 'owner', 'original', 'late-identity', 'late-owner'] as const)
    test(`recovery preserves both checkouts when the ${changed} changes`, async () => {
      const w = await fixture(`project-move-repair-${changed}`);
      const reviewed = await w.offer();
      const gitDir = (await setupGit(w.target, 'rev-parse', '--absolute-git-dir')).trim();
      const run = w.io.git.runBytes;
      w.io.git.runBytes = async (program, args, options) => {
        const result = await run(program, args, options);
        if (args.includes('move')) throw new Error('interrupted after rename');
        return result;
      };
      expect((await w.apply(reviewed)).status).toBe(409);
      const change = async () => {
        if (changed.includes('identity')) {
          await rename(reviewed.destination!, `${reviewed.destination!}-kept`);
          await mkdir(reviewed.destination!);
          for (const name of ['.git', 'README.md'])
            await Bun.write(
              path.join(reviewed.destination!, name),
              await Bun.file(path.join(`${reviewed.destination!}-kept`, name)).text(),
            );
        } else if (changed.includes('owner')) await Bun.write(path.join(gitDir, 'worktree-owner'), 'another-owner');
        else {
          await mkdir(w.target);
          await Bun.write(path.join(w.target, 'keep.txt'), 'new occupant');
        }
      };
      if (changed.startsWith('late')) {
        let injected = false;
        w.io.git.runBytes = async (program, args, options) => {
          const result = await run(program, args, options);
          if (!injected && args.includes('worktree') && args.includes('list')) {
            injected = true;
            await change();
          }
          return result;
        };
      } else await change();
      const retry = await w.apply(reviewed);
      expect(retry.status).toBe(409);
      expect(JSON.stringify(retry.json)).toContain(
        changed === 'original' ? 'occupied' : changed.includes('identity') ? 'identity' : 'marker',
      );
      expect((await w.listing()).worktrees.some(row => row.main)).toBe(true);
      expect(await Bun.file(path.join(reviewed.destination!, 'README.md')).text()).toBe('# fixture\n');
      if (changed.includes('identity'))
        expect(await Bun.file(path.join(`${reviewed.destination!}-kept`, 'README.md')).text()).toBe('# fixture\n');
      if (changed === 'original') expect(await Bun.file(path.join(w.target, 'keep.txt')).text()).toBe('new occupant');
    });

  test('a replacement folder with identical Git metadata and HEAD cannot use the reviewed offer', async () => {
    const w = await fixture('project-move-replacement');
    const reviewed = await w.offer();
    await rename(w.target, `${w.target}-original`);
    await mkdir(w.target);
    for (const file of ['.git', 'README.md'])
      await Bun.write(path.join(w.target, file), await Bun.file(path.join(`${w.target}-original`, file)).text());
    expect((await w.apply(reviewed)).status).toBe(409);
    expect(await Bun.file(path.join(w.target, 'README.md')).text()).toBe('# fixture\n');
    expect(await Bun.file(path.join(`${w.target}-original`, 'README.md')).text()).toBe('# fixture\n');
  });

  test('a configure-authorized full read recovers the registry after Git moved the checkout without moving it again', async () => {
    const w = await fixture('project-move-registry-crash');
    const reviewed = await w.offer();
    const run = w.io.git.runBytes;
    w.io.git.runBytes = async (program, args, options) => {
      const result = await run(program, args, options);
      if (args.includes('move')) throw new Error('synthetic crash after Git moved the checkout');
      return result;
    };
    expect((await w.apply(reviewed)).status).toBe(409);
    const listing = await w.listing();
    expect(listing.worktrees.find(row => row.path === reviewed.destination)?.tracked).toBe('adopted');
    expect(await Bun.file(path.join(reviewed.destination!, 'README.md')).text()).toBe('# fixture\n');
  });

  test('says what the live ferret is doing: working, starting, idle, or not proven', async () => {
    const w = await fixture('project-move-ferret-words');
    const reviewed = await w.offer();
    const says = async (activity: 'working' | 'starting' | 'idle' | undefined) => {
      w.sessions([{ id: 'one', cwd: w.target, status: 'running', ...(activity === undefined ? {} : { activity }) }]);
      return (await w.offer()).reason;
    };
    expect(await says('working')).toBe('A ferret is working in this checkout.');
    expect(await says('starting')).toBe('A ferret is starting in this checkout.');
    expect(await says(undefined)).toBe('A live ferret is in this checkout.');
    expect(await says('idle')).toBe('An idle ferret is still in this checkout.');
    const refused = await w.apply(reviewed);
    expect(refused.status).toBe(409);
    expect(JSON.stringify(refused.json)).toContain('an idle ferret is still in this checkout');
    w.sessions([{ id: 'one', cwd: w.target, status: 'running', activity: 'starting' }]);
    expect(JSON.stringify((await w.apply(reviewed)).json)).toContain('a ferret is starting in this checkout');
  });

  test('refuses an occupied destination without overwriting it', async () => {
    const w = await fixture('project-move-occupied');
    const move = await w.offer();
    await mkdir(move.destination!, { recursive: true });
    await Bun.write(path.join(move.destination!, 'keep.txt'), 'existing destination\n');
    expect((await w.apply(move)).status).toBe(409);
    expect(await Bun.file(path.join(move.destination!, 'keep.txt')).text()).toBe('existing destination\n');
    expect(await Bun.file(path.join(w.target, '.git')).exists()).toBe(true);
  });
});
