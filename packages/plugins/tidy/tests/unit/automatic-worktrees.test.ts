import { expect, test } from 'bun:test';
import { ProjectInfoSchema } from '@ferretry/plugin-projects/contract';
import type { RepoWorktreeRow, WorktreeRemovalDecision, ManagedWorktreeSummary } from '@ferretry/core-ferrets/contract';
import type { BranchPullResult } from '@ferretry/plugin-pulls/contract';
import { TidyWorktreesService } from '../../daemon/lib/worktrees/service.ts';
const head = 'a'.repeat(40);
const folder = '/synthetic/tree';
const identity = { recordId: 'row', branchRef: 'refs/heads/feature', checkout: '1:2', head };
function world() {
  const project = ProjectInfoSchema.parse({
    id: '00000000-0000-4000-8000-000000000001',
    name: 'Synthetic',
    path: '/synthetic/repo',
    source: 'existing-folder',
    createdAt: '2026-11-01T00:00:00.000Z',
    git: { commonDirectory: '/synthetic/repo/.git' },
    repos: [{ path: '.', provider: 'github', remote: 'https://github.com/synthetic/repo' }],
  });
  let projects = [project];
  let rows: RepoWorktreeRow[] = [
    {
      path: folder,
      main: false,
      bare: false,
      tracked: 'managed',
      ferrets: [],
      live: {
        head,
        branch: 'feature',
        detached: false,
        upstream: 'origin/feature',
        ahead: 0,
        behind: 0,
        integrated: true,
        undetermined: [],
        status: {
          staged: false,
          unstaged: false,
          untracked: false,
          ignored: true,
          conflicted: false,
          dirtySubmodule: false,
          truncated: false,
        },
      },
    },
  ];
  let registry: ManagedWorktreeSummary[] = [
    {
      path: folder,
      branch: 'feature',
      repositoryRoot: project.path,
      commonDirectory: project.git!.commonDirectory,
      relativeCwd: '',
      createdAt: project.createdAt,
      initialHead: head,
      branchPreexisted: false,
    },
  ];
  let removal: WorktreeRemovalDecision = {
    path: folder,
    branch: 'feature',
    head,
    reviewedIdentity: identity,
    removable: true,
    blockers: [],
  };
  let pull: BranchPullResult = {
    branch: 'feature',
    outcome: 'pull',
    pull: {
      number: 1,
      state: 'merged',
      headSha: head,
      createdAt: project.createdAt,
      mergedAt: project.createdAt,
      url: 'https://github.com/synthetic/repo/pull/1',
    },
  };
  let truncated = false;
  let fail = false;
  let trashFails = false;
  const calls: unknown[] = [];
  const handed: unknown[] = [];
  const asked: (string | undefined)[] = [];
  const needs: ConstructorParameters<typeof TidyWorktreesService>[0] = {
    projects: () => ({ find: async () => project, list: async () => projects }),
    pulls: () => ({ branchPulls: async () => [pull] }),
    ferrets: {
      managedWorktrees: async () => registry,
      repoWorktrees: async (commonDirectory, only) => {
        asked.push(only);
        if (fail) throw new Error('unreadable');
        return { commonDirectory, worktrees: rows, total: rows.length, truncated };
      },
      checkWorktreeTrash: async () => removal,
      trashWorktree: async (request, authorized) => {
        if (trashFails) throw new Error('stale');
        calls.push(request);
        handed.push(authorized);
        return {
          path: folder,
          branch: 'feature',
          phase: 'held',
          trashedAt: project.createdAt,
          expiresAt: project.createdAt,
        };
      },
    },
  };
  return {
    needs,
    project,
    get rows() {
      return rows;
    },
    set rows(value) {
      rows = value;
    },
    get registry() {
      return registry;
    },
    set registry(value) {
      registry = value;
    },
    get projects() {
      return projects;
    },
    set projects(value) {
      projects = value;
    },
    get removal() {
      return removal;
    },
    set removal(value) {
      removal = value;
    },
    get pull() {
      return pull;
    },
    set pull(value) {
      pull = value;
    },
    truncate: () => {
      truncated = true;
    },
    fail: () => {
      fail = true;
    },
    trashFails: () => {
      trashFails = true;
    },
    calls,
    handed,
    asked,
    service: new TidyWorktreesService(needs),
  };
}
const yes = { confirm: async () => true, authorized: () => true };
test('Tidy hands Core the callers authorization, and does not even call Core once it says no', async () => {
  const w = world();
  await w.service.trashMergedWorktree(folder, yes);
  expect(w.handed).toEqual([yes]);
  for (const confirm of [async () => false, async () => Promise.reject(new Error('unreadable'))]) {
    const answer = { confirm, authorized: () => true };
    const result = await w.service.trashMergedWorktree(folder, answer);
    expect(result.trashed).toBe(false);
    expect(result.reason).toContain('No longer authorized');
  }
  expect(w.handed).toEqual([yes]);
});
test('automatic Tidy delegates only a current merged verdict and exact identity to Ferrets trash', async () => {
  const w = world();
  expect(await w.service.trashMergedWorktree(folder, yes)).toEqual({
    trashed: true,
    reason: 'PR #1 merged; clean, pushed and idle',
  });
  expect(w.calls).toEqual([{ path: folder, expectedHead: head, expectedIdentity: identity }]);
  expect((await w.service.list(w.project.id)).rows[0]!.verdict.removable).toBe(false);
});
test('a trash verdict asks Core for the one named checkout, never the whole repository', async () => {
  const w = world();
  await w.service.trashMergedWorktree(folder, yes);
  expect(w.asked).toEqual([folder]);
  await w.service.list(w.project.id);
  expect(w.asked).toEqual([folder, undefined]);
});
test.each([
  ['both live', {}, true],
  ['Projects off', { projects: () => undefined }, false],
  ['Pulls off', { pulls: () => undefined }, false],
] as const)('trash is ready only while Projects and Pulls are live: %s', async (_name, off, expected) => {
  const w = world();
  expect(new TidyWorktreesService({ ...w.needs, ...off }).ready()).toBe(expected);
});
test('Projects being off gives no automatic permission', async () => {
  const w = world();
  expect(
    (await new TidyWorktreesService({ ...w.needs, projects: () => undefined }).trashMergedWorktree(folder, yes))
      .trashed,
  ).toBe(false);
  expect(w.calls).toEqual([]);
});
test.each(['missing', 'duplicate', 'removed', 'unresolved'] as const)(
  'a %s registry row cannot authorize trash',
  async kind => {
    const w = world();
    w.registry =
      kind === 'missing'
        ? []
        : kind === 'duplicate'
          ? [...w.registry, ...w.registry]
          : w.registry.map(row => ({
              ...row,
              ...(kind === 'removed' ? { removedAt: w.project.createdAt } : { unresolved: 'unfinished' }),
            }));
    expect((await w.service.trashMergedWorktree(folder, yes)).trashed).toBe(false);
    expect(w.calls).toEqual([]);
  },
);
test.each(['missing', 'duplicate'] as const)('a %s project match keeps the folder', async kind => {
  const w = world();
  w.projects = kind === 'missing' ? [] : [w.project, w.project];
  expect((await w.service.trashMergedWorktree(folder, yes)).trashed).toBe(false);
  expect(w.calls).toEqual([]);
});
test.each([
  'truncated',
  'unreadable',
  'missing-row',
  'duplicate-row',
  'open',
  'stale-head',
  'no-identity',
  'valuable-ignored',
  'trash-refused',
] as const)('incomplete evidence %s keeps the folder', async kind => {
  const w = world();
  if (kind === 'truncated') w.truncate();
  if (kind === 'unreadable') w.fail();
  if (kind === 'missing-row') w.rows = [];
  if (kind === 'duplicate-row') w.rows = [...w.rows, ...w.rows];
  if (kind === 'open' && w.pull.outcome === 'pull') w.pull = { ...w.pull, pull: { ...w.pull.pull, state: 'open' } };
  if (kind === 'stale-head') w.rows = w.rows.map(row => ({ ...row, live: { ...row.live, head: 'b'.repeat(40) } }));
  if (kind === 'no-identity') w.removal = { ...w.removal, reviewedIdentity: undefined };
  if (kind === 'valuable-ignored')
    w.removal = {
      ...w.removal,
      removable: false,
      blockers: [{ code: 'git_error', message: 'kept: ignored entry .env' }],
    };
  if (kind === 'trash-refused') w.trashFails();
  const result = await w.service.trashMergedWorktree(folder, yes);
  expect(result.trashed).toBe(false);
  expect(w.calls).toEqual([]);
  if (kind === 'valuable-ignored') expect(result.reason).toContain('.env');
});
test('an unreadable registry keeps the folder', async () => {
  const w = world();
  expect(
    (
      await new TidyWorktreesService({
        ...w.needs,
        ferrets: {
          ...w.needs.ferrets,
          managedWorktrees: async () => {
            throw new Error('registry');
          },
        },
      }).trashMergedWorktree(folder, yes)
    ).trashed,
  ).toBe(false);
  expect(w.calls).toEqual([]);
});
