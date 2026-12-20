import { expect, test } from 'bun:test';
import { WardenDiskGuard } from '../../daemon/lib/disk-guard.ts';
type Candidate = { path: string; owner: string; endedAt: string };
const row = (n = 0): Candidate => ({
  path: `/work/${String(n).padStart(2, '0')}`,
  owner: `ended-${n}`,
  endedAt: '2026-12-01T00:00:00.000Z',
});
function world() {
  let enabled = true,
    tidyOn = true,
    stopped = false,
    purges = 0,
    reads = 0,
    purgeFails = false;
  let rows: readonly Candidate[] = [row()];
  let read = async (): Promise<readonly Candidate[]> => rows;
  let held = async (_id: string) => false;
  let kept = new Set<string>();
  const actions: string[] = [],
    records: { folder: string; trashed: boolean; reason: string }[] = [];
  let act = async (path: string) => {
    actions.push(path);
    return { trashed: true, reason: 'merged' };
  };
  const deps: ConstructorParameters<typeof WardenDiskGuard>[0] = {
    enabled: async () => enabled,
    tidy: () => (tidyOn ? { trashMergedWorktree: async path => await act(path) } : undefined),
    ferrets: {
      worktreeTrashCandidates: async () => {
        reads++;
        return await read();
      },
      purgeTrashed: async () => {
        purges++;
        if (purgeFails) throw new Error('row unavailable');
      },
    },
    kept: async () => kept,
    held: async id => await held(id),
    record: (folder, result) => records.push({ folder, ...result }),
  };
  return {
    deps,
    guard: new WardenDiskGuard(deps),
    actions,
    records,
    stopped: () => stopped,
    get reads() {
      return reads;
    },
    get purges() {
      return purges;
    },
    enable: (v: boolean) => {
      enabled = v;
    },
    tidy: (v: boolean) => {
      tidyOn = v;
    },
    stop: () => {
      stopped = true;
    },
    rows: (v: typeof rows) => {
      rows = v;
    },
    read: (v: typeof read) => {
      read = v;
    },
    held: (v: typeof held) => {
      held = v;
    },
    keep: (v: Set<string>) => {
      kept = v;
    },
    act: (v: typeof act) => {
      act = v;
    },
    purgeFails: () => {
      purgeFails = true;
    },
  };
}
test('asks Tidy for Core-proven managed owners and honors kept owners', async () => {
  const w = world();
  await w.guard.look();
  expect(w.actions).toEqual([row().path]);
  expect(w.purges).toBe(1);
  expect(w.reads).toBe(2);
  w.keep(new Set([row().owner]));
  await w.guard.look();
  expect(w.actions).toHaveLength(1);
});
test.each(['disabled', 'tidy-off', 'stopped', 'no-candidate-port'] as const)('does nothing when %s', async why => {
  const w = world();
  if (why === 'disabled') w.enable(false);
  if (why === 'tidy-off') w.tidy(false);
  if (why === 'stopped') w.stop();
  if (why === 'no-candidate-port') w.deps.ferrets.worktreeTrashCandidates = undefined;
  await w.guard.look(w.stopped);
  expect(w.actions).toEqual([]);
  expect(w.purges).toBe(0);
});
test('old Tidy without the additive method grants no cleanup', async () => {
  const w = world();
  await new WardenDiskGuard({ ...w.deps, tidy: () => ({}) }).look();
  expect(w.actions).toEqual([]);
});
test.each(['path', 'owner', 'endedAt'] as const)('fresh Core evidence changing %s keeps the folder', async key => {
  const w = world();
  let n = 0;
  w.read(async () => (++n === 1 ? [row()] : [{ ...row(), [key]: 'changed' }]));
  await w.guard.look();
  expect(w.actions).toEqual([]);
});
test('an owner kept during the last Core read stays', async () => {
  const w = world();
  let n = 0;
  w.read(async () => {
    if (++n === 2) w.keep(new Set([row().owner]));
    return [row()];
  });
  await w.guard.look();
  expect(w.actions).toEqual([]);
});
test('a hold at either boundary keeps that candidate and continues with later owners', async () => {
  const w = world();
  w.rows([row(), row(1), row(2)]);
  const looked = new Map<string, number>();
  w.held(async id => {
    const n = (looked.get(id) ?? 0) + 1;
    looked.set(id, n);
    return id === row().owner || (id === row(1).owner && n === 2);
  });
  await w.guard.look();
  expect(w.actions).toEqual([row(2).path]);
});
test.each(['first-hold', 'last-read', 'last-hold'] as const)('shutdown at %s starts nothing', async when => {
  const w = world();
  let holds = 0,
    reads = 0;
  w.held(async () => {
    if ((when === 'first-hold' && ++holds === 1) || (when === 'last-hold' && ++holds === 2)) w.stop();
    return false;
  });
  w.read(async () => {
    if (++reads === 2 && when === 'last-read') w.stop();
    return [row()];
  });
  await w.guard.look(w.stopped);
  expect(w.actions).toEqual([]);
});
test('a candidate read or action failure is recorded and cannot block later candidates', async () => {
  const w = world();
  w.rows([row(), row(1), row(2)]);
  w.held(async id => {
    if (id === row().owner) throw new Error('unknown screen');
    return false;
  });
  w.act(async path => {
    if (path === row(1).path) throw new Error('unreadable folder');
    w.actions.push(path);
    return { trashed: false, reason: 'not merged' };
  });
  await w.guard.look();
  expect(w.actions).toEqual([row(2).path]);
  expect(w.records.map(x => x.folder)).toEqual([row().path, row(1).path, row(2).path]);
});
test('an unavailable purge does not stop candidate cleanup', async () => {
  const w = world();
  w.purgeFails();
  await w.guard.look();
  expect(w.actions).toEqual([row().path]);
  expect(w.records[0]!.folder).toBe('');
});
test('rotation reaches candidate26 even if the first25 stay forever, then wraps', async () => {
  const w = world();
  w.rows(Array.from({ length: 30 }, (_, i) => row(i)));
  w.act(async path => {
    w.actions.push(path);
    return { trashed: false, reason: 'not merged' };
  });
  await w.guard.look();
  expect(w.actions).toHaveLength(25);
  await w.guard.look();
  expect(new Set(w.actions).size).toBe(30);
  expect(w.actions.slice(25, 30)).toEqual([25, 26, 27, 28, 29].map(n => row(n).path));
  w.rows([row(1)]);
  await w.guard.look();
  expect(w.actions.at(-1)).toBe(row(1).path);
  w.rows([]);
  await w.guard.look();
});
test('one look runs at a time, and an unreadable initial read releases that lock', async () => {
  const w = world();
  let release!: () => void;
  const wait = new Promise<void>(resolve => {
    release = resolve;
  });
  w.read(async () => {
    await wait;
    return [row()];
  });
  const first = w.guard.look();
  await Promise.resolve();
  await w.guard.look();
  release();
  await first;
  expect(w.actions).toHaveLength(1);
  w.read(async () => {
    throw new Error('unknown registry');
  });
  await expect(w.guard.look()).rejects.toThrow();
  w.read(async () => [row()]);
  await w.guard.look();
  expect(w.actions).toHaveLength(2);
});
test('a stopped look after the first candidate leaves later candidates alone', async () => {
  const w = world();
  w.rows([row(), row(1)]);
  w.act(async path => {
    w.actions.push(path);
    w.stop();
    return { trashed: true, reason: 'merged' };
  });
  await w.guard.look(w.stopped);
  expect(w.actions).toEqual([row().path]);
});
