import { afterAll, describe, expect, test } from 'bun:test';
import { cleanupTempDirectories } from '../support/repository.ts';
import { worktreeRouteWorld } from '../../../support/daemon/worktree-world.ts';

/**
 * The managed-worktree write and check routes of Ferrets (R-0410, R-0211, R-0411) over real Git and the kernel's real
 * roots. They moved here from the unit parity file: what they prove IS the real Git child (the checkout made, checked and
 * removed on a real disk), which a unit test may not start.
 */
describe('the managed worktrees write and check routes (real Git over the real roots)', () => {
  afterAll(async () => {
    await cleanupTempDirectories();
  });

  test('R-0410 POST /v1/worktrees answers 200 { worktree, cwd }: a checkout under the managed root, recorded and owned', async () => {
    const world = await worktreeRouteWorld('r0410');
    const made = await world.call('POST /v1/worktrees', {
      body: { sourcePath: world.repository.root, branch: 'feat/new', sessionId: 'ses-1' },
    });
    expect(made.status).toBe(200);
    const body = made.json as { worktree: Record<string, unknown>; cwd: string };
    expect(Object.keys(body).sort()).toEqual(['cwd', 'worktree']);
    expect(body.worktree).toMatchObject({
      branch: 'feat/new',
      repositoryRoot: world.repository.root,
      relativeCwd: '',
      initialHead: world.repository.head,
      branchPreexisted: false,
      ownerSessionId: 'ses-1',
      sharedWith: [],
    });
    expect(String(body.worktree.path).startsWith(world.io.managedRoot)).toBe(true);
    expect(body.cwd).toBe(body.worktree.path as string);
    const listed = (await world.call('GET /v1/worktrees')).json as {
      worktrees: { path: string }[];
      managedRoot: string;
    };
    expect(listed.worktrees.map(row => row.path)).toEqual([body.worktree.path as string]);
  });

  test('R-0410 a body that is not a managed-worktree request is a 400 and nothing is made', async () => {
    const world = await worktreeRouteWorld('r0410-bad');
    const refused = await world.call('POST /v1/worktrees', { body: { sourceCwd: world.repository.root, branch: 'x' } });
    expect([refused.status, (refused.json as { code: string }).code]).toEqual([400, 'invalid_request']);
    expect(((await world.call('GET /v1/worktrees')).json as { worktrees: unknown[] }).worktrees).toEqual([]);
  });

  test('R-0211 GET /v1/worktrees/removal answers 200 with the verdict for a checkout the registry holds, and its blockers say why', async () => {
    const world = await worktreeRouteWorld('r0211');
    const made = await world.call('POST /v1/worktrees', {
      body: { sourcePath: world.repository.root, branch: 'feat/check', sessionId: 'ses-1' },
    });
    const path = (made.json as { worktree: { path: string } }).worktree.path;
    const verdict = await world.call('GET /v1/worktrees/removal', { query: { path } });
    expect(verdict.status).toBe(200);
    expect(verdict.json).toMatchObject({
      removable: false,
      path,
      branch: 'feat/check',
      head: world.repository.head,
      // A fresh checkout has no pushed commit: the one blocker a person may knowingly accept.
      blockers: [{ code: 'unpushed_commits', override: 'accept_unpushed_commits' }],
      branchDeletion: { deletable: false },
    });
  });

  // Removal is the slowest route here by design: it makes a checkout, asks for the verdict, is refused, then removes
  // it, and every one of those reads is a Git child spawned with the checkout PINNED as its working directory (about
  // 45 serial spawns, measured at ~35 ms each against ~3 ms of Git itself, ~1.6 s on a quiet machine, ~2.3 s beside
  // other test files). Five seconds left CI's loaded runners nothing to spare (a 5000 ms timeout, then parity-ticks
  // R-0411 failing with it); the work is legitimately serial, so the bound is what moves, not the assertions.
  const WORKTREE_REMOVE_TIMEOUT_MS = 30_000;
  test(
    'R-0411 POST /v1/worktrees/remove answers 200 { path, branch, branchRetained, removedAt } and takes the checkout off the disk',
    async () => {
      const world = await worktreeRouteWorld('r0411');
      const made = await world.call('POST /v1/worktrees', {
        body: { sourcePath: world.repository.root, branch: 'feat/gone', sessionId: 'ses-1' },
      });
      const path = (made.json as { worktree: { path: string } }).worktree.path;
      const refused = await world.call('POST /v1/worktrees/remove', {
        body: { path, overrides: [], deleteBranch: false, confirmations: [] },
      });
      expect([refused.status, (refused.json as { code: string }).code]).toEqual([409, 'unsafe_remove']);
      const removed = await world.call('POST /v1/worktrees/remove', {
        body: { path, overrides: ['accept_unpushed_commits'], deleteBranch: false, confirmations: [] },
      });
      expect(removed.status).toBe(200);
      expect(removed.json).toEqual({
        path,
        branch: 'feat/gone',
        branchRetained: true,
        removedAt: expect.any(String),
        branchBlockers: [],
      });
      expect(await Bun.file(path).exists()).toBe(false);
      const listed = (await world.call('GET /v1/worktrees')).json as {
        worktrees: { path: string; removedAt?: string }[];
      };
      expect(listed.worktrees.map(row => [row.path, row.removedAt !== undefined])).toEqual([[path, true]]);
    },
    WORKTREE_REMOVE_TIMEOUT_MS,
  );
});
