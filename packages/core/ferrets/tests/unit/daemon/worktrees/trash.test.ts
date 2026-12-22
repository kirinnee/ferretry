import { WorktreeError } from '../../../../daemon/lib/worktrees/errors.ts';
import { expect, test } from 'bun:test';
import { answering, saying } from '../../../support/daemon/trash-authorization.ts';
import { WorktreeTrash } from '../../../../daemon/lib/worktrees/trash.ts';
import type { ManagedWorktree, WorktreeRemovalIdentity } from '../../../../daemon/lib/worktrees/types.ts';
import { withFolderMoved, type ManagedWorktreeRegistryState } from '../../../../daemon/lib/worktrees/registry.ts';
import type { WorktreeSessionFact } from '../../../../daemon/lib/worktrees/service.ts';
import { WORKTREE_TRASH_KEEP_MS } from '../../../../daemon/lib/worktrees/trash-policy.ts';
const yes = answering(async () => true);
const at = '2026-11-16T00:00:00.000Z';
const identity: WorktreeRemovalIdentity = { checkout: '1:2', gitDirectory: '1:3', commonDirectory: '1:4' };
const initial: ManagedWorktree = {
  version: 1,
  path: '/work/feature',
  branch: 'feature',
  repositoryRoot: '/repo',
  commonDir: '/repo/.git',
  gitDir: '/repo/.git/worktrees/feature',
  ownershipToken: 'own',
  createdAt: at,
  initialHead: 'a'.repeat(40),
  branchPreexisted: false,
  ownerSessionId: 'ended',
  sourceCwd: '/repo',
  relativeCwd: '',
};
const request = {
  path: initial.path,
  expectedHead: initial.initialHead,
  expectedIdentity: { recordId: 'own', branchRef: 'refs/heads/feature', checkout: '1:2', head: initial.initialHead },
};

test('overlapping purge requests share one native walk until it completes', async () => {
  const w = world();
  await w.guard.trash(request, yes);
  w.setNow(new Date(Date.parse(at) + WORKTREE_TRASH_KEEP_MS).toISOString());
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => {
    entered = resolve;
  });
  const paused = new Promise<void>(resolve => {
    release = resolve;
  });
  let walks = 0;
  const purge = w.deps.disk.purge;
  w.deps.disk.purge = async (...args) => {
    walks++;
    entered();
    await paused;
    await purge(...args);
  };
  const first = w.guard.purge(yes);
  await started;
  const second = w.guard.purge(yes);
  release();
  await Promise.all([first, second]);
  expect(second).toBe(first);
  expect(walks).toBe(1);
  await w.guard.purge(yes);
  expect(walks).toBe(1);
});
function world() {
  let state: ManagedWorktreeRegistryState = { worktrees: [{ ...initial }], intents: [] };
  let now = at;
  let use: boolean | undefined = false;
  let sessions: readonly WorktreeSessionFact[] | undefined = [
    {
      id: 'ended',
      cwd: initial.path,
      status: 'stopped',
      finishedAt: '2026-11-01T00:00:00.000Z',
      mode: 'auto',
      birth: 'agent',
    },
  ];
  let location: 'held' | 'original' = 'held';
  let moves = 0;
  let restores = 0;
  let deletes = 0;
  let locked = false;
  let writeFault = false;
  let changeOnDisk = false;
  let failRestore = false;
  let changedAfterMove = false;
  const registry = {
    read: async () => state,
    write: async (mutate: (s: ManagedWorktreeRegistryState) => ManagedWorktreeRegistryState) => {
      if (writeFault) throw new Error('disk full');
      state = mutate(state);
    },
  };
  const deps: ConstructorParameters<typeof WorktreeTrash>[0] = {
    registry,
    clock: { nowIso: () => now },
    managedRoot: '/work',
    processInUse: async () => use,
    exclusive: async act => await act(),
    sessions: { sessions: async () => sessions },
    terminals: {
      roots: async () => [],
      withRemoval: async (_path, act) => {
        locked = true;
        try {
          return await act();
        } finally {
          locked = false;
        }
      },
    },
    operations: {
      create: async () => {
        throw new Error('unused');
      },
      examine: async () => {
        throw new Error('unused');
      },
      adopt: async () => {
        throw new Error('unused');
      },
      presence: async () => ({ kind: 'owned' }),
      remove: async input => {
        expect(locked).toBe(true);
        expect(input.retainQuarantine).toBe(true);
        expect(input.deleteBranch).toBe(false);
        await input.refreshEvidence!();
        await input.recordRemovalIdentity!(identity);
        moves++;
        return { path: initial.path, branch: 'feature', branchRetained: true, branchBlockers: [], removedAt: at };
      },
    },
    disk: {
      restorable: async () => {},
      unchanged: async () => {
        if (changedAfterMove) throw new Error('a commit landed after the last look');
      },
      location: async (_entry, check) => {
        await check();
        return location;
      },
      restore: async (_entry, check) => {
        if (changeOnDisk)
          state = {
            ...state,
            worktrees: state.worktrees.map(row => ({ ...row, ownershipToken: row.ownershipToken + 'x' })),
          };
        await check();
        if (failRestore) {
          location = 'original';
          throw new Error('crash after inverse rename');
        }
        restores++;
      },
      purge: async (_entry, check, record) => {
        await check();
        await record({ ...identity, checkoutRemoved: true });
        await check();
        await record({ ...identity, checkoutRemoved: true, metadataCleanupStarted: true });
        await check();
        deletes++;
      },
    },
  };
  const guard = new WorktreeTrash(deps);
  return {
    guard,
    deps,
    get state() {
      return state;
    },
    set state(s) {
      state = s;
    },
    get moves() {
      return moves;
    },
    get restores() {
      return restores;
    },
    get deletes() {
      return deletes;
    },
    setNow: (v: string) => {
      now = v;
    },
    setUse: (v: typeof use) => {
      use = v;
    },
    setSessions: (v: typeof sessions) => {
      sessions = v;
    },
    setLocation: (v: typeof location) => {
      location = v;
    },
    setFault: (v: boolean) => {
      writeFault = v;
    },
    setChanged: () => {
      changeOnDisk = true;
    },
    setRestoreFault: () => {
      failRestore = true;
    },
    setChangedAfterMove: () => {
      changedAfterMove = true;
    },
  };
}
test('trash journal precedes the retained move, retry is idempotent, and purge journals each deletion phase', async () => {
  const w = world();
  expect((await w.guard.trash(request, yes)).phase).toBe('held');
  expect(() => withFolderMoved(w.state, '/work', '/moved')).toThrow('restore or purge');
  expect(w.moves).toBe(1);
  await w.guard.trash(request, yes);
  expect(w.moves).toBe(1);
  await w.guard.purge(yes);
  expect(w.deletes).toBe(0);
  w.setNow(new Date(Date.parse(at) + WORKTREE_TRASH_KEEP_MS).toISOString());
  await w.guard.purge(yes);
  expect(w.deletes).toBe(1);
  expect(w.state.worktrees[0]!.removedAt).toBeDefined();
  expect(w.state.worktrees[0]!.trash).toBeUndefined();
});
test('a purge journalled pending is listed as uncertain, proves restore integrity, and can resume', async () => {
  const w = world();
  await w.guard.trash(request, yes);
  w.setNow(new Date(Date.parse(at) + WORKTREE_TRASH_KEEP_MS).toISOString());
  const purge = w.deps.disk.purge;
  w.deps.disk.purge = async (_entry, check, record) => {
    await check();
    await record(identity, 'purge-pending');
    throw new Error('permission gone before the first delete');
  };
  await w.guard.purge(yes);
  expect(w.state.worktrees[0]!.trash!.phase).toBe('purge-pending');
  expect((await w.guard.list())[0]!.phase).toBe('purge-pending');
  // Nothing was deleted: a later purge picks the pending row up again.
  w.deps.disk.purge = purge;
  await w.guard.purge(yes);
  expect(w.deletes).toBe(1);
  // And a pending row restores like a held one.
  const other = world();
  await other.guard.trash(request, yes);
  other.setNow(new Date(Date.parse(at) + WORKTREE_TRASH_KEEP_MS).toISOString());
  other.deps.disk.purge = async (_entry, check, record) => {
    await check();
    await record(identity, 'purge-pending');
    throw new Error('permission gone before the first delete');
  };
  await other.guard.purge(yes);
  await other.guard.restore(initial.path);
  expect(other.restores).toBe(1);
  expect(other.state.worktrees[0]!.trash).toBeUndefined();
});
test('restore records its obligation before acting; restart retries a failed restore and clears only after success', async () => {
  const w = world();
  await w.guard.trash(request, yes);
  w.setRestoreFault();
  await expect(w.guard.restore(initial.path)).rejects.toThrow('crash after inverse rename');
  expect(w.state.worktrees[0]!.trash!.phase).toBe('restoring');
  const good = {
    ...w.deps.disk,
    restore: async (_entry: ManagedWorktree, check: () => Promise<void>) => {
      await check();
    },
  };
  const restarted = new WorktreeTrash({ ...w.deps, disk: good });
  expect((await restarted.list())[0]!.phase).toBe('restoring');
  await restarted.purge(yes);
  expect(await restarted.list()).toEqual([]);
  await expect(restarted.restore(initial.path)).rejects.toThrow('not restorable');
});
test('a change that lands after the last look sends the moved checkout back and says so', async () => {
  const w = world();
  w.setChangedAfterMove();
  await expect(w.guard.trash(request, yes)).rejects.toThrow('put back');
  expect(w.moves).toBe(1);
  expect(w.restores).toBe(1);
  expect(await w.guard.list()).toEqual([]);
  expect(w.state.worktrees[0]!.trash).toBeUndefined();
});
test('a crash between the rename and its second look is settled the same way by the next call', async () => {
  const w = world();
  await w.guard.trash(request, yes);
  w.state = {
    ...w.state,
    worktrees: w.state.worktrees.map(row => ({ ...row, trash: { ...row.trash!, phase: 'moving' } })),
  };
  w.setChangedAfterMove();
  await expect(w.guard.trash(request, yes)).rejects.toThrow('abandoned');
  expect(w.restores).toBe(1);
  expect(await w.guard.list()).toEqual([]);
});
test('an abandoned move keeps the checkout and does not fabricate a successful trash answer', async () => {
  const w = world();
  await w.guard.trash(request, yes);
  w.state = {
    ...w.state,
    worktrees: w.state.worktrees.map(row => ({ ...row, trash: { ...row.trash!, phase: 'moving' } })),
  };
  w.setLocation('original');
  await expect(w.guard.trash(request, yes)).rejects.toThrow('abandoned');
  expect(w.restores).toBe(1);
  expect(await w.guard.list()).toEqual([]);
});
test.each(['missing', 'duplicate', 'removed', 'removing', 'moving', 'intent'] as const)(
  'unsettled %s registry refuses before any act',
  async kind => {
    const w = world();
    const row = w.state.worktrees[0]!;
    w.state =
      kind === 'missing'
        ? { worktrees: [], intents: [] }
        : kind === 'duplicate'
          ? { worktrees: [row, row], intents: [] }
          : kind === 'intent'
            ? { ...w.state, intents: [{ ...row, declaredAt: at }] }
            : {
                ...w.state,
                worktrees: [
                  {
                    ...row,
                    ...(kind === 'removed'
                      ? { removedAt: at }
                      : kind === 'removing'
                        ? { removalStartedAt: at }
                        : { pendingMove: { destination: '/elsewhere', identity } }),
                  },
                ],
              };
    await expect(w.guard.trash(request, yes)).rejects.toThrow('unsettled');
    expect(w.moves).toBe(0);
  },
);
test.each(['recordId', 'branchRef', 'head'] as const)('stale reviewed %s refuses', async key => {
  const w = world();
  await expect(
    w.guard.trash({ ...request, expectedIdentity: { ...request.expectedIdentity, [key]: 'changed' } }, yes),
  ).rejects.toThrow('reviewed');
  expect(w.moves).toBe(0);
});
test.each(['missing', 'unknown', 'live', 'shared', 'no-date', 'recent', 'future'] as const)(
  'incomplete or active owner evidence %s cannot authorize trash',
  async kind => {
    const w = world();
    const row: WorktreeSessionFact = {
      id: 'ended',
      cwd: initial.path,
      status: 'stopped',
      finishedAt: '2026-11-01T00:00:00.000Z',
      mode: 'auto',
      birth: 'agent',
    };
    w.setSessions(
      kind === 'missing'
        ? []
        : kind === 'unknown'
          ? undefined
          : kind === 'shared'
            ? [row, { ...row, id: 'second', status: 'running' }]
            : [
                {
                  ...row,
                  ...(kind === 'live'
                    ? { status: 'running' as const }
                    : kind === 'no-date'
                      ? { finishedAt: undefined }
                      : kind === 'recent'
                        ? { finishedAt: at }
                        : kind === 'future'
                          ? { finishedAt: '2026-12-01T00:00:00.000Z' }
                          : {}),
                },
              ],
    );
    await expect(w.guard.trash(request, yes)).rejects.toThrow('seven days');
    expect(w.moves).toBe(0);
  },
);
test.each([true, undefined])('unproven process table %s keeps folder', async use => {
  const w = world();
  w.setUse(use);
  await expect(w.guard.trash(request, yes)).rejects.toThrow('process');
  expect(w.moves).toBe(0);
});
test('invalid clock and a failed durable write never move a checkout', async () => {
  const w = world();
  w.setNow('unreadable');
  await expect(w.guard.trash(request, yes)).rejects.toThrow();
  w.setNow(at);
  w.setFault(true);
  await expect(w.guard.trash(request, yes)).rejects.toThrow('disk full');
  expect(w.moves).toBe(0);
});
test('a replaced registry row is never cleared by restore, and list preserves the unresolved obligation', async () => {
  const w = world();
  await w.guard.trash(request, yes);
  w.setChanged();
  await expect(w.guard.restore(initial.path)).rejects.toThrow('changed');
  expect((await w.guard.list())[0]!.phase).toBe('restoring');
  // An expired row that is still mid-restore is never purged.
  w.setNow(new Date(Date.parse(at) + WORKTREE_TRASH_KEEP_MS).toISOString());
  await w.guard.purge(yes);
  expect(w.deletes).toBe(0);
  expect((await w.guard.list())[0]!.phase).toBe('restoring');
});
test('an expired moving entry is never purged until it is positively held; unreadable time leaves trash untouched', async () => {
  const w = world();
  await w.guard.trash(request, yes);
  w.state = {
    ...w.state,
    worktrees: w.state.worktrees.map(row => ({ ...row, trash: { ...row.trash!, phase: 'moving' } })),
  };
  w.setNow(new Date(Date.parse(at) + WORKTREE_TRASH_KEEP_MS).toISOString());
  const locate = w.deps.disk.location;
  w.deps.disk.location = async () => {
    throw new Error('quarantine unreadable');
  };
  await w.guard.purge(yes);
  expect(w.deletes).toBe(0);
  w.deps.disk.location = locate;
  w.setNow('invalid');
  await w.guard.purge(yes);
  expect(w.deletes).toBe(0);
});
test('trash can use a host without a terminal exclusion only after all evidence passes', async () => {
  const w = world();
  const guard = new WorktreeTrash({
    ...w.deps,
    terminals: { roots: async () => [] },
    operations: {
      ...w.deps.operations,
      remove: async input => {
        await input.recordRemovalIdentity!(identity);
        return { path: initial.path, branch: 'feature', branchRetained: true, branchBlockers: [], removedAt: at };
      },
    },
  });
  await guard.trash(request, yes);
  await guard.restore(initial.path);
  expect(await guard.list()).toEqual([]);
});
test('a registry row replaced just before the durable intent cannot authorize a move', async () => {
  const w = world();
  const guard = new WorktreeTrash({
    ...w.deps,
    operations: {
      ...w.deps.operations,
      remove: async input => {
        w.state = { ...w.state, worktrees: w.state.worktrees.map(row => ({ ...row, ownershipToken: 'replacement' })) };
        await input.recordRemovalIdentity!(identity);
        throw new Error('should never move');
      },
    },
  });
  await expect(guard.trash(request, yes)).rejects.toThrow('checkout record changed');
  expect(w.moves).toBe(0);
});

test('the candidate read starts at managed owners and excludes unsettled or occupied rows', async () => {
  const w = world();
  expect(await w.guard.candidates()).toEqual([
    { path: initial.path, owner: 'ended', endedAt: '2026-11-01T00:00:00.000Z' },
  ]);
  const base = w.state.worktrees[0]!;
  w.state = {
    ...w.state,
    worktrees: [
      { ...base, path: '/work', ownerSessionId: 'ended' },
      { ...base, path: '/outside/a' },
      { ...base, removedAt: at },
      { ...base, removalStartedAt: at },
      { ...base, pendingMove: {} as never },
      { ...base, ownerSessionId: undefined },
    ],
  };
  expect(await w.guard.candidates()).toEqual([]);
  w.state = { ...w.state, worktrees: [base], intents: [{ path: initial.path } as never] };
  expect(await w.guard.candidates()).toEqual([]);
  w.state = { ...w.state, intents: [] };
  await w.guard.trash(request, yes);
  expect(await w.guard.candidates()).toEqual([]);
});
test('a kept purge row logs once and cannot starve a later row', async () => {
  const w = world();
  await w.guard.trash(request, yes);
  const first = w.state.worktrees[0]!;
  w.state = { ...w.state, worktrees: [first, { ...first, path: '/work/later' }] };
  w.setNow('2026-11-24T00:00:00.000Z');
  const kept: string[] = [];
  const guard = new WorktreeTrash({
    ...w.deps,
    kept: path => kept.push(path),
    disk: {
      ...w.deps.disk,
      purge: async entry => {
        if (entry.path === initial.path) throw new Error('unreadable');
      },
    },
  });
  await guard.purge(yes);
  expect(kept).toEqual([initial.path]);
  expect(w.state.worktrees[0]!.trash?.phase).toBe('held');
  expect(w.state.worktrees[1]!.removedAt).toBeString();
});

test.each(['moving', 'restoring'] as const)(
  'the hourly purge settles an interrupted %s without a person listing trash',
  async phase => {
    const w = world();
    await w.guard.trash(request, yes);
    w.state = { ...w.state, worktrees: w.state.worktrees.map(row => ({ ...row, trash: { ...row.trash!, phase } })) };
    w.setNow('2026-11-24T00:00:00.000Z');
    await w.guard.purge(yes);
    expect(w.state.worktrees[0]!.trash).toBeUndefined();
    expect(w.deletes).toBe(phase === 'moving' ? 1 : 0);
    expect(w.restores).toBe(phase === 'restoring' ? 1 : 0);
  },
);

test.each(['moving', 'restoring'] as const)(
  'listing a %s row is read-only until the hourly recovery pass',
  async phase => {
    const w = world();
    await w.guard.trash(request, yes);
    w.state = { ...w.state, worktrees: w.state.worktrees.map(row => ({ ...row, trash: { ...row.trash!, phase } })) };
    const before = JSON.stringify(w.state);
    const restores = w.restores;
    expect((await w.guard.list())[0]!.phase).toBe(phase);
    expect(JSON.stringify(w.state)).toBe(before);
    expect(w.restores).toBe(restores);
  },
);

test('the existing ferret-move exclusion spans the entire forward trash act', async () => {
  const w = world();
  let held = false,
    entered = 0;
  const remove = w.deps.operations.remove;
  const guard = new WorktreeTrash({
    ...w.deps,
    withFerretMove: async (_path, act) => {
      entered++;
      held = true;
      try {
        return await act();
      } finally {
        held = false;
      }
    },
    operations: {
      ...w.deps.operations,
      remove: async input => {
        expect(held).toBe(true);
        return await remove(input);
      },
    },
  });
  await guard.trash(request, yes);
  expect(entered).toBe(1);
  expect(held).toBe(false);
});

test('a fresh restore checks the original name before writing a restoring intent', async () => {
  const w = world();
  await w.guard.trash(request, yes);
  w.setLocation('original');
  await expect(w.guard.restore(initial.path)).rejects.toThrow();
  expect(w.state.worktrees[0]!.trash!.phase).toBe('held');
  expect(w.restores).toBe(0);
});

test('repository-only relocation carries ordinary rows and keeps trash metadata unrepaired and unpurgeable', async () => {
  const w = world();
  await w.guard.trash(request, yes);
  const held = w.state.worktrees[0]!;
  const ordinary = { ...initial, path: '/repo/ordinary', ownershipToken: 'ordinary' };
  const moved = withFolderMoved({ worktrees: [held, ordinary], intents: [] }, '/repo', '/new-repo');
  expect(moved.worktrees[0]).toEqual(held);
  expect(moved.worktrees[1]!.commonDir).toBe('/new-repo/.git');
});

test.each(['held', 'occupied'] as const)('a known refused restore returns its %s source to held', async kind => {
  const w = world();
  await w.guard.trash(request, yes);
  let reads = 0;
  const guard = new WorktreeTrash({
    ...w.deps,
    disk: {
      ...w.deps.disk,
      location: async () => {
        if (++reads > 1 && kind === 'occupied') throw new WorktreeError('destination_exists', 'occupied');
        return 'held';
      },
      restore: async () => {
        throw new Error('refused before inverse rename');
      },
    },
  });
  await expect(guard.restore(initial.path)).rejects.toThrow('refused');
  expect(w.state.worktrees[0]!.trash!.phase).toBe('held');
});

test('an authorization that turns to no after the journal is settled at once; a crash is left to the next settle', async () => {
  // Asked at the admission, with the first proof, with the proof before the journal, and (this fake) again just before the rename.
  const late = (w: ReturnType<typeof world>) => {
    w.deps.operations.remove = async input => {
      await input.refreshEvidence!();
      await input.recordRemovalIdentity!(identity);
      await input.refreshEvidence!();
      throw new Error('crash');
    };
  };
  const answerNoSecond = () => {
    let asked = 0;
    return answering(async () => ++asked < 4);
  };
  const unmoved = world();
  late(unmoved);
  unmoved.setLocation('original');
  await expect(unmoved.guard.trash(request, answerNoSecond())).rejects.toThrow('no longer authorized');
  expect(unmoved.state.worktrees[0]!.trash).toBeUndefined();
  expect(unmoved.restores).toBe(1);
  const moved = world();
  late(moved);
  await expect(moved.guard.trash(request, answerNoSecond())).rejects.toThrow('no longer authorized');
  expect(moved.state.worktrees[0]!.trash!.phase).toBe('held');
  const unproved = world();
  late(unproved);
  unproved.deps.disk.location = async () => {
    throw new Error('cannot tell');
  };
  await expect(unproved.guard.trash(request, answerNoSecond())).rejects.toThrow('no longer authorized');
  expect(unproved.state.worktrees[0]!.trash!.phase).toBe('moving');
  // A plain failure (a crash) is not settled here.
  const crashed = world();
  late(crashed);
  await expect(crashed.guard.trash(request, yes)).rejects.toThrow('crash');
  expect(crashed.state.worktrees[0]!.trash!.phase).toBe('moving');
});
test('a trash or a purge that is not authorized does nothing', async () => {
  const w = world();
  await expect(
    w.guard.trash(
      request,
      answering(async () => false),
    ),
  ).rejects.toThrow('no longer authorized');
  await expect(
    w.guard.trash(
      request,
      answering(async () => {
        throw new Error('unreadable');
      }),
    ),
  ).rejects.toThrow('no longer authorized');
  expect(w.moves).toBe(0);
  await w.guard.trash(request, yes);
  w.setNow(new Date(Date.parse(at) + WORKTREE_TRASH_KEEP_MS).toISOString());
  await w.guard.purge(answering(async () => false));
  expect(w.deletes).toBe(0);
  let asked = 0;
  // Yes at the admission and for the folder, no at the first proof of its purge: nothing is deleted.
  await w.guard.purge(answering(async () => ++asked <= 2));
  expect(w.deletes).toBe(0);
  expect(w.state.worktrees[0]!.trash).toBeDefined();
});

test('the synchronous last look stops a move whose permission went after the fresh read, and a throw is a no', async () => {
  for (const revoke of ['no', 'throws'] as const) {
    const w = world();
    let gone = false;
    w.deps.operations.remove = async input => {
      await input.refreshEvidence!();
      gone = true;
      input.permit!();
      throw new Error('the last look let it through');
    };
    w.setLocation('original');
    const authorization = saying(() => {
      if (!gone) return true;
      if (revoke === 'throws') throw new Error('memory unreadable');
      return false;
    });
    await expect(w.guard.trash(request, authorization)).rejects.toThrow('no longer authorized');
    expect(w.moves).toBe(0);
  }
});
test('the purge hands the walk a synchronous last look that refuses once permission is gone', async () => {
  const w = world();
  await w.guard.trash(request, yes);
  w.setNow(new Date(Date.parse(at) + WORKTREE_TRASH_KEEP_MS).toISOString());
  let allowed = true,
    reached = 0;
  w.deps.disk.purge = async (_entry, _check, _record, permit) => {
    permit();
    reached++;
    allowed = false;
    permit();
    reached++;
  };
  await w.guard.purge(saying(() => allowed));
  expect(reached).toBe(1);
  expect(w.state.worktrees[0]!.trash).toBeDefined();
});
