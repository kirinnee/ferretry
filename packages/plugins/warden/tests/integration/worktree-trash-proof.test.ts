/**
 * END-TO-END DATA-SAFETY PROOF (proof cases machine-10 and machine-16): Warden's hourly cleanup, Tidy's real verdict
 * and Core's real seven-day trash and purge, over a real repository with real linked worktrees.
 *
 * Wired as the daemon wires it (`180-disk-guard.feature.ts`, `worktrees.feature.ts`, Tidy's `daemon/index.ts`):
 *   WardenDiskGuard -> TidyWorktreesService.trashMergedWorktree -> Core WorktreeTrash.trash / .purge
 * with Core's own git gateway, registry, quarantine and clock. Nothing stands in for the verdict or the authorization.
 * What IS injected, because it is not the code under proof: GitHub's answer to "is this branch's PR merged, and at which
 * head" (Pulls), the project registry (Projects), the ferret roster and process table (ended owners, nothing running).
 * The merged answer is the most dangerous one it can be: every branch below has a MERGED pull request, so only the
 * folder's own state stands between it and the trash.
 */
import { afterAll, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import { TrashWorktreeRequestSchema, WorktreesFile } from '@ferretry/core-ferrets/contract';
import { ProjectInfoSchema } from '@ferretry/plugin-projects/contract';
import type { BranchPullResult } from '@ferretry/plugin-pulls/contract';
import { TidyWorktreesService } from '../../../tidy/daemon/lib/worktrees/service.ts';
import { buildWorktrees } from '../../../../core/ferrets/daemon/modules/worktrees.ts';
import { quarantinePath } from '../../../../core/ferrets/daemon/adapters/worktrees/quarantine.ts';
import { FerretFolderGuard } from '../../../../core/ferrets/daemon/lib/worktrees/ferret-folders.ts';
import { WORKTREE_TRASH_KEEP_MS } from '../../../../core/ferrets/daemon/lib/worktrees/trash-policy.ts';
import type { ManagedWorktree } from '../../../../core/ferrets/daemon/lib/worktrees/types.ts';
import { worktreeRouteWorld } from '../../../../core/ferrets/tests/support/daemon/worktree-world.ts';
import {
  cleanupTempDirectories,
  setupGit,
  tempDirectory,
  tempRepositoryWithOrigin,
} from '../../../../core/ferrets/tests/integration/daemon/support/repository.ts';
import { effectiveWardenConfig, type WardenFile } from '../../contract/index.ts';
import feature from '../../daemon/features/180-disk-guard.feature.ts';
import type { WardenContext } from '../../daemon/features/shared.ts';
import { parseStoredWardenConfig } from '../../daemon/lib/config.ts';

afterAll(cleanupTempDirectories);

const IGNORED = 'node_modules/\n.direnv/\ncoverage/\ndist/\n.env\nnotes/\n';
const ENDED = '2026-11-01T00:00:00.000Z';
const REPO_URL = 'https://github.com/synthetic/repo';

/** Every file's bytes under a folder, hashed, plus git's own view of it: identical before and after means untouched. */
async function files(folder: string, root = folder): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) out.push(...(await files(full, root)));
    else if (entry.isFile())
      out.push(
        `${path.relative(root, full)} ${createHash('sha256')
          .update(await readFile(full))
          .digest('hex')}`,
      );
  }
  return out.sort();
}
async function snapshot(folder: string): Promise<string> {
  const git = async (...args: string[]) => await setupGit(folder, ...args);
  return JSON.stringify({
    files: await files(folder),
    head: (await git('rev-parse', 'HEAD')).trim(),
    branch: (await git('symbolic-ref', '--short', 'HEAD')).trim(),
    status: await git('status', '--porcelain=v2', '--untracked-files=all'),
  });
}
const exists = async (target: string) =>
  await stat(target).then(
    () => true,
    () => false,
  );

async function world() {
  let remote = '';
  const w = await worktreeRouteWorld('t23-trash-proof', undefined, undefined, {
    repository: async label => {
      const made = await tempRepositoryWithOrigin(label, IGNORED);
      remote = made.remote;
      return made;
    },
  });
  const owners = new Map<string, string>();
  const keptReasons: string[] = [];
  const folders = new FerretFolderGuard();
  const sessions = async () =>
    [...owners].map(([id, cwd]) => ({
      id,
      cwd,
      status: 'stopped' as const,
      finishedAt: ENDED,
      mode: 'auto' as const,
      birth: 'agent' as const,
    }));
  const built = buildWorktrees({
    state: w.state.port([WorktreesFile]),
    clock: w.clock,
    io: w.io,
    sessions,
    terminalRoots: async () => [],
    trashKept: (p, reason) => keptReasons.push(`${p}: ${reason}`),
    stateHomeHolding: async () => undefined,
    processInUse: async () => false,
    withFerretMove: async <T>(folder: string, move: () => Promise<T>) => await folders.move(folder, move),
    newId: (() => {
      let n = 0;
      return () => `ownership-token-${++n}`;
    })(),
  });
  const rows = (): ManagedWorktree[] => JSON.parse(w.state.raw(WorktreesFile)!).worktrees;
  const rowOf = (branch: string) => rows().find(row => row.branch === branch)!;
  /** A managed worktree on `branch` owned by an ended, autonomous ferret, with one pushed commit. */
  const make = async (branch: string) => {
    const made = await w.call('POST /v1/worktrees', {
      body: { sourcePath: w.repository.root, branch, sessionId: `ended-${branch}` },
    });
    expect(made.status).toBe(200);
    const target = rowOf(branch).path;
    owners.set(`ended-${branch}`, target);
    await Bun.write(path.join(target, `${branch}.txt`), `work of ${branch}\n`);
    await setupGit(target, 'add', '.');
    await setupGit(target, 'commit', '-qm', `feat: ${branch}`);
    await setupGit(target, 'push', '-qu', 'origin', branch);
    return target;
  };
  return { ...w, built, rows, rowOf, make, keptReasons, remote };
}

/** Core's port exactly as `worktrees.feature.ts` builds it (the same calls, the same request parsing). */
function corePort(built: Awaited<ReturnType<typeof world>>['built']) {
  return {
    checkWorktreeTrash: async (target: string) => await built.service.checkRemoval(target, undefined, true, true),
    checkWorktreeRemoval: async (target: string, cwd?: string) => await built.service.checkRemoval(target, cwd, true),
    worktreeTrashCandidates: async () => await built.trash!.candidates(),
    trashWorktree: async (request: unknown, authorization: never) =>
      await built.trash!.trash(TrashWorktreeRequestSchema.parse(request), authorization),
    purgeTrashed: async (authorization: never) => await built.trash!.purge(authorization),
    repoWorktrees: async (commonDirectory: string, only?: string) =>
      await built.listRepo(commonDirectory, undefined, only),
    managedWorktrees: async () => await built.service.records(),
  } as unknown as FerretsApi;
}

test('hourly cleanup: unpushed, dirty, valuable-ignored and foreign folders stay; a merged clean one is trashed, then purged after seven days; a stash is kept', async () => {
  const w = await world();
  const repo = w.repository.root;
  const heads = new Map<string, string>();

  // (a1) an unpushed commit: the PR merged at the PUSHED head, the folder is one commit ahead.
  const a1 = await w.make('unpushed');
  await Bun.write(path.join(a1, 'only-here.txt'), 'never pushed\n');
  await setupGit(a1, 'add', '.');
  await setupGit(a1, 'commit', '-qm', 'wip: not pushed');
  // (a2) an unpushed commit AND a stale answer: GitHub says merged at exactly the folder's own head.
  const a2 = await w.make('unpushed-stale');
  await Bun.write(path.join(a2, 'only-here.txt'), 'never pushed either\n');
  await setupGit(a2, 'add', '.');
  await setupGit(a2, 'commit', '-qm', 'wip: not pushed');
  heads.set('unpushed-stale', (await setupGit(a2, 'rev-parse', 'HEAD')).trim());
  // (b) uncommitted work: a tracked edit and an untracked file.
  const b = await w.make('dirty');
  await Bun.write(path.join(b, 'README.md'), 'edited, not committed\n');
  await Bun.write(path.join(b, 'untracked-notes.txt'), 'only on disk\n');
  // (f) clean, merged and pushed, but it holds an ignored file that cannot be rebuilt: a `.env`.
  const f = await w.make('valuable');
  await Bun.write(path.join(f, '.env'), 'API_TOKEN=only-here\n');
  // (c) the only work is a stash.
  const c = await w.make('stashed');
  await Bun.write(path.join(c, 'README.md'), 'work that lives in the stash\n');
  await Bun.write(path.join(c, 'stash-only.txt'), 'untracked, stashed with -u\n');
  await setupGit(c, 'stash', 'push', '-u', '-qm', 'keep me');
  const stashRef = (await setupGit(repo, 'rev-parse', 'refs/stash')).trim();
  const stashDiff = await setupGit(repo, 'stash', 'show', '-p', '--include-untracked', 'stash@{0}');
  // (e) clean, merged, pushed.
  const e = await w.make('finished');
  // (d) a linked worktree of ANOTHER checkout of the same repository (a second clone), merged, pushed and clean.
  const clone = await tempDirectory('t23-second-clone');
  await setupGit(clone, 'clone', '-q', w.remote, 'second');
  const second = path.join(clone, 'second');
  const d = path.join(clone, 'foreign-worktree');
  await setupGit(second, 'worktree', 'add', '-qb', 'foreign', d);
  await Bun.write(path.join(d, 'foreign.txt'), 'someone else\n');
  await setupGit(d, 'add', '.');
  await setupGit(d, 'commit', '-qm', 'feat: foreign');
  await setupGit(d, 'push', '-qu', 'origin', 'foreign');

  // GitHub: every branch has a MERGED pull request. It is the head it was merged at, read from the pushed ref.
  const merged = async (branch: string): Promise<BranchPullResult> => ({
    branch,
    outcome: 'pull',
    pull: {
      number: 1,
      state: 'merged',
      headSha:
        heads.get(branch) ??
        (
          await setupGit(repo, 'rev-parse', `refs/remotes/origin/${branch}`).catch(
            async () => await setupGit(second, 'rev-parse', `refs/remotes/origin/${branch}`),
          )
        ).trim(),
      createdAt: ENDED,
      mergedAt: ENDED,
      url: `${REPO_URL}/pull/1`,
    },
  });
  await setupGit(repo, 'fetch', '-q', 'origin');
  await setupGit(second, 'fetch', '-q', 'origin');
  const project = ProjectInfoSchema.parse({
    id: '00000000-0000-4000-8000-000000000001',
    name: 'Synthetic',
    path: repo,
    source: 'existing-folder',
    createdAt: ENDED,
    git: { commonDirectory: path.join(repo, '.git') },
    repos: [{ path: '.', provider: 'github', remote: REPO_URL }],
  });
  const ferrets = corePort(w.built);
  const tidy = new TidyWorktreesService({
    ferrets,
    projects: () => ({ find: async () => project, list: async () => [project] }),
    pulls: () => ({ branchPulls: async (_project, _repo, branches) => await Promise.all(branches.map(merged)) }),
  });

  // Warden's real hourly feature, registered as the daemon registers it, reading the switch from a real warden.yaml
  // document (`effectiveWardenConfig` + `parseStoredWardenConfig`, the same parse the daemon runs).
  const decisions: Array<{ folder: string; trashed: boolean; reason: string }> = [];
  let wardenFile: WardenFile = {};
  const currentConfig = async () => parseStoredWardenConfig(effectiveWardenConfig(wardenFile)).config;
  let tick: (() => void) | undefined;
  const armed = feature.register({
    kernel: {
      clock: {
        every: (_every: number, callback: () => void) => {
          tick = callback;
          return () => {};
        },
      },
      log: {
        info: (_event: string, data: { folder: string; trashed: boolean; reason: string }) => decisions.push(data),
        warn: (event: string) => {
          throw new Error(`the hourly cleanup could not read its inputs: ${event}`);
        },
      },
      config: { file: () => wardenFile },
    },
    ferrets,
    host: {
      tidy: () => ({ trashReady: () => tidy.ready(), trashMergedWorktree: tidy.trashMergedWorktree.bind(tidy) }),
    },
    currentConfig,
    late: { service: { blessingRevision: () => 0, blessedOwners: async () => new Set<string>() } },
  } as unknown as WardenContext).arm!(() => false);
  /** One hourly tick, awaited to its end. */
  const hour = async () => {
    tick!();
    await armed.drain!();
  };

  const snaps = new Map<string, string>();
  const keep = { a1, a2, b, d, f } as const;
  const tips = new Map<string, string>();
  for (const branch of ['unpushed', 'unpushed-stale', 'dirty', 'stashed', 'finished', 'valuable'])
    tips.set(branch, (await setupGit(repo, 'rev-parse', `refs/heads/${branch}`)).trim());
  tips.set('foreign', (await setupGit(second, 'rev-parse', 'refs/heads/foreign')).trim());
  for (const [name, folder] of Object.entries({ ...keep, c })) snaps.set(name, await snapshot(folder));
  const stashList = await setupGit(repo, 'stash', 'list', '--format=%H %gd %gs');
  expect(stashList).toContain('keep me');
  const unpushedCommit = (await setupGit(a1, 'rev-parse', 'HEAD')).trim();
  const unchanged = async () => {
    for (const [name, folder] of Object.entries(keep)) {
      expect(await exists(folder)).toBe(true);
      expect(await snapshot(folder)).toBe(snaps.get(name)!);
    }
    expect((await setupGit(a1, 'rev-parse', 'HEAD')).trim()).toBe(unpushedCommit);
    expect(await setupGit(repo, 'stash', 'list', '--format=%H %gd %gs')).toBe(stashList);
    expect(await setupGit(repo, 'rev-parse', 'refs/stash')).toBe(`${stashRef}\n`);
    expect(await setupGit(repo, 'stash', 'show', '-p', '--include-untracked', 'stash@{0}')).toBe(stashDiff);
    for (const [branch, tip] of tips) {
      const where = branch === 'foreign' ? second : repo;
      expect((await setupGit(where, 'rev-parse', `refs/heads/${branch}`)).trim()).toBe(tip);
    }
    const trashed = (await w.built.trash!.list()).map(row => row.branch);
    for (const branch of ['unpushed', 'unpushed-stale', 'dirty', 'valuable']) expect(trashed).not.toContain(branch);
    expect(w.rows().filter(row => row.branch !== 'stashed' && row.branch !== 'finished' && row.removedAt)).toEqual([]);
  };

  // CONTROL: the switch is OFF by default. Three hourly ticks past the seven days move nothing, e included.
  w.clock.advance(WORKTREE_TRASH_KEEP_MS + 60_000);
  for (let i = 0; i < 3; i++) await hour();
  expect(await exists(e)).toBe(true);
  expect(await exists(c)).toBe(true);
  expect(await w.built.trash!.list()).toEqual([]);
  expect(decisions).toEqual([]);
  await unchanged();

  // The owner turns the switch ON (warden.yaml mayActAlone.cleanUpWorktrees). The ended owners are past seven days.
  wardenFile = { mayActAlone: { cleanUpWorktrees: true } } as WardenFile;
  await hour();
  const trashed = (await w.built.trash!.list()).map(row => row.branch).sort();
  // Only the two clean, merged, pushed folders went to trash: the finished one and the stash-only one (its work is the
  // repository's stash, not the folder's). The armed harness is not vacuous.
  expect(trashed).toEqual(['finished', 'stashed']);
  for (const folder of [e, c]) expect(await exists(folder)).toBe(false);
  for (const branch of ['finished', 'stashed']) expect(await exists(quarantinePath(w.rowOf(branch)))).toBe(true);
  expect(decisions.filter(row => row.trashed).length).toBe(2);
  // The four managed folders that must stay were each offered, refused and given a reason; which layer said so is not
  // asserted (several independent layers hold the same line, and the mutation runs show each one), only that none moved.
  for (const folder of [a1, a2, b, f]) {
    const answers = decisions.filter(row => row.folder === folder);
    expect(answers.length).toBeGreaterThan(0);
    for (const answer of answers) {
      expect(answer.trashed).toBe(false);
      expect(answer.reason).not.toBe('');
    }
  }
  // (d) is no folder Ferretry manages: Core never offers it, and a direct ask is refused.
  expect(decisions.some(row => row.folder === d)).toBe(false);
  const direct = await tidy.trashMergedWorktree(d, { confirm: async () => true, authorized: () => true });
  expect(direct).toEqual({ trashed: false, reason: 'The recorded worktree is missing or ambiguous' });
  await unchanged();

  // One hour short of seven days the purge runs and leaves both trashed folders exactly where they are.
  w.clock.advance(WORKTREE_TRASH_KEEP_MS - 60 * 60_000);
  await hour();
  expect((await w.built.trash!.list()).map(row => row.branch).sort()).toEqual(['finished', 'stashed']);
  for (const branch of ['finished', 'stashed']) expect(await exists(quarantinePath(w.rowOf(branch)))).toBe(true);
  await unchanged();

  // Seven days (and an hour) after the move the purge runs (and every kept folder is looked at again).
  w.clock.advance(2 * 60 * 60_000);
  await hour();
  for (const branch of ['finished', 'stashed']) {
    expect(await exists(quarantinePath(w.rowOf(branch)))).toBe(false);
    expect(w.rowOf(branch).removedAt).toBeString();
    expect(await exists(w.rowOf(branch).gitDir)).toBe(false);
  }
  expect(await w.built.trash!.list()).toEqual([]);
  await unchanged();
  await hour();
  await unchanged();
  expect(w.keptReasons).toEqual([]);

  // The stash outlived the folder's trash AND its purge, and its work can be recovered in a new checkout.
  const recovery = path.join(await tempDirectory('t23-recovery'), 'recovered');
  await setupGit(repo, 'worktree', 'add', '-qb', 'recovered', recovery, 'main');
  await setupGit(recovery, 'stash', 'apply', '-q', 'stash@{0}');
  expect(await readFile(path.join(recovery, 'README.md'), 'utf8')).toBe('work that lives in the stash\n');
  expect(await readFile(path.join(recovery, 'stash-only.txt'), 'utf8')).toBe('untracked, stashed with -u\n');
});
