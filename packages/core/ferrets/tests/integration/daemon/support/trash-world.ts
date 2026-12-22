/** The retained-trash world the split trash suites share: a real repository with origin, one managed checkout, injected facts. */
import { expect } from 'bun:test';
import { WorktreesFile } from '../../../../contract/index.ts';
import { buildWorktrees } from '../../../../daemon/modules/worktrees.ts';
import { answering } from '../../../support/daemon/trash-authorization.ts';
import { worktreeRouteWorld } from '../../../support/daemon/worktree-world.ts';
import { setupGit, tempRepositoryWithOrigin } from './repository.ts';
import type { WorktreeSessionFact } from '../../../../daemon/lib/worktrees/service.ts';
import type { ManagedWorktree } from '../../../../daemon/lib/worktrees/types.ts';
import { FerretFolderGuard } from '../../../../daemon/lib/worktrees/ferret-folders.ts';

const yes = answering(async () => true);
const IGNORED = 'node_modules/\n.direnv/\ncoverage/\ndist/\n.env\nnotes/\n';

export async function fixture(monotonic?: { elapsedMs(): number }, withLease = true) {
  const w = await worktreeRouteWorld('retained-trash', undefined, undefined, {
    repository: label => tempRepositoryWithOrigin(label, IGNORED),
  });
  const made = await w.call('POST /v1/worktrees', {
    body: { sourcePath: w.repository.root, branch: 'finished', sessionId: 'ended' },
  });
  expect(made.status).toBe(200);
  const row = (): ManagedWorktree => JSON.parse(w.state.raw(WorktreesFile)!).worktrees[0];
  const target = row().path;
  await setupGit(target, 'branch', '--set-upstream-to=origin/main');
  let sessions: readonly WorktreeSessionFact[] | undefined = [
    {
      id: 'ended',
      cwd: target,
      status: 'stopped',
      finishedAt: '2026-11-01T00:00:00.000Z',
      mode: 'auto',
      birth: 'agent',
    },
  ];
  let processUse: boolean | undefined = false;
  let terminals: readonly string[] | undefined = [];
  const terminalSamples: number[] = [];
  let onTerminals: (read: number) => void = () => {};
  const kept: string[] = [];
  const folders = new FerretFolderGuard();
  const build = () =>
    buildWorktrees({
      state: w.state.port([WorktreesFile]),
      clock: w.clock,
      io: w.io,
      sessions: async () => sessions,
      monotonic,
      terminalRoots: async () => {
        terminalSamples.push(monotonic?.elapsedMs() ?? 0);
        onTerminals(terminalSamples.length);
        return terminals;
      },
      trashKept: (_path, reason) => kept.push(reason),
      stateHomeHolding: async () => undefined,
      processInUse: async () => processUse,
      newId: () => 'unused-token',
      ...(withLease
        ? { withFerretMove: async <T>(folder: string, move: () => Promise<T>) => await folders.move(folder, move) }
        : {}),
    });
  const built = build();
  const request = async () => {
    const verdict = await built.service.checkRemoval(target, undefined, true, true);
    expect(verdict.reviewedIdentity).toBeDefined();
    return { path: target, expectedHead: verdict.head!, expectedIdentity: verdict.reviewedIdentity! };
  };
  const trash = async () => await built.trash!.trash(await request(), yes);
  return {
    ...w,
    row,
    target,
    built,
    build,
    request,
    trash,
    setSessions: (value: typeof sessions) => {
      sessions = value;
    },
    kept,
    terminalSamples,
    folders,
    setTerminals: (value: typeof terminals) => {
      terminals = value;
    },
    atTerminalRead: (act: typeof onTerminals) => {
      onTerminals = act;
    },
    setProcess: (value: typeof processUse) => {
      processUse = value;
    },
  };
}
