import { expect, test } from 'bun:test';
import type { TrashAuthorization } from '@ferretry/core-ferrets/contract';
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
    ready = true,
    stopped = false,
    purges = 0,
    reads = 0,
    purgeFails = false;
  let rows: readonly Candidate[] = [row()];
  let read = async (): Promise<readonly Candidate[]> => rows;
  let kept = new Set<string>();
  const actions: string[] = [],
    records: { folder: string; trashed: boolean; reason: string }[] = [];
  let act = async (path: string, _authorized: TrashAuthorization) => {
    actions.push(path);
    return { trashed: true, reason: 'merged' };
  };
  let keptFails = false;
  let purgeAsk: ((authorized: TrashAuthorization) => Promise<void>) | undefined;
  let blessings = 0;
  const deps: ConstructorParameters<typeof WardenDiskGuard>[0] = {
    enabled: async () => enabled,
    enabledNow: () => enabled,
    blessingRevision: () => blessings,
    tidy: () =>
      tidyOn
        ? {
            trashReady: () => ready,
            trashMergedWorktree: async (path, authorized) => await act(path, authorized),
          }
        : undefined,
    ferrets: {
      worktreeTrashCandidates: async () => {
        reads++;
        return await read();
      },
      purgeTrashed: async authorized => {
        purges++;
        await purgeAsk?.(authorized);
        if (purgeFails) throw new Error('row unavailable');
      },
    },
    kept: async () => {
      if (keptFails) throw new Error('blessings damaged');
      return kept;
    },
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
    blessed: () => {
      blessings++;
    },
    enable: (v: boolean) => {
      enabled = v;
    },
    tidy: (v: boolean) => {
      tidyOn = v;
    },
    ready: (v: boolean) => {
      ready = v;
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

    keep: (v: Set<string>) => {
      kept = v;
    },
    act: (v: typeof act) => {
      act = v;
    },
    purgeFails: () => {
      purgeFails = true;
    },
    keptFails: () => {
      keptFails = true;
    },
    purgeAsk: (v: typeof purgeAsk) => {
      purgeAsk = v;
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
test.each(['disabled', 'tidy-off', 'stopped'] as const)('does nothing when %s', async why => {
  const w = world();
  if (why === 'disabled') w.enable(false);
  if (why === 'tidy-off') w.tidy(false);
  if (why === 'stopped') w.stop();
  await w.guard.look(w.stopped);
  expect(w.actions).toEqual([]);
  expect(w.purges).toBe(0);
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
test.each(['initial-read', 'fresh-read', 'last-kept'] as const)('shutdown at %s starts nothing', async when => {
  const w = world();
  let reads = 0,
    keeps = 0;
  w.read(async () => {
    reads++;
    if ((when === 'initial-read' && reads === 1) || (when === 'fresh-read' && reads === 2)) w.stop();
    return [row()];
  });
  const guard = new WardenDiskGuard({
    ...w.deps,
    kept: async () => {
      if (++keeps === 2 && when === 'last-kept') w.stop();
      return new Set();
    },
  });
  await guard.look(w.stopped);
  expect(w.actions).toEqual([]);
});
test('a candidate read or action failure is recorded and cannot block later candidates', async () => {
  const w = world();
  w.rows([row(), row(1), row(2)]);
  let reads = 0;
  w.read(async () => {
    if (++reads === 2) throw new Error('candidate unreadable');
    return [row(), row(1), row(2)];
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

test('an unreadable blessing list starts nothing', async () => {
  const w = world();
  const guard = new WardenDiskGuard({
    ...w.deps,
    kept: async () => {
      throw new Error('unreadable blessings');
    },
  });
  await expect(guard.look()).rejects.toThrow('unreadable blessings');
  expect(w.actions).toEqual([]);
  expect(w.purges).toBe(0);
});

test('Tidy or Pulls not live keeps the existing trash and retains nothing new', async () => {
  const w = world();
  w.ready(false);
  await w.guard.look();
  expect(w.actions).toEqual([]);
  expect(w.purges).toBe(0);
  expect(w.reads).toBe(0);
  const unreadable = new WardenDiskGuard({
    ...w.deps,
    tidy: () => ({
      trashReady: () => {
        throw new Error('Tidy answered nothing');
      },
      trashMergedWorktree: async () => ({ trashed: true, reason: 'x' }),
    }),
  });
  await unreadable.look();
  expect(w.actions).toEqual([]);
  expect(w.purges).toBe(0);
});
test.each(['switched-off', 'tidy-gone', 'disarmed'] as const)(
  'authorization lost %s after the lists were read hands Core nothing',
  async why => {
    const w = world();
    let reads = 0;
    w.read(async () => {
      // The second read is the fresh one right before the handoff.
      if (++reads === 2) {
        if (why === 'switched-off') w.enable(false);
        if (why === 'tidy-gone') w.tidy(false);
        if (why === 'disarmed') w.stop();
      }
      return [row()];
    });
    await w.guard.look(w.stopped);
    expect(w.actions).toEqual([]);
    expect(w.purges).toBe(1);
  },
);
test('drain waits for the act Core already admitted and no later candidate starts', async () => {
  const w = world();
  w.rows([row(), row(1)]);
  let release!: () => void;
  const inFlight = new Promise<void>(resolve => {
    release = resolve;
  });
  let entered!: () => void;
  const started = new Promise<void>(resolve => {
    entered = resolve;
  });
  w.act(async path => {
    w.actions.push(path);
    entered();
    await inFlight;
    return { trashed: true, reason: 'merged' };
  });
  const look = w.guard.look(w.stopped);
  await started;
  w.stop();
  let drained = false;
  const waiting = w.guard.drain().then(() => {
    drained = true;
  });
  await Promise.resolve();
  expect(drained).toBe(false);
  release();
  await waiting;
  await look;
  expect(drained).toBe(true);
  expect(w.actions).toEqual([row().path]);
  await w.guard.drain();
});

/** Each way the answer can turn to no between the candidate read and the act (or the purge). */
const TURNS = [
  'disarmed',
  'cleanup switched off',
  'provider lost',
  'verdict inputs not live',
  'blessings unreadable',
  'owner blessed',
] as const;
function turn(w: ReturnType<typeof world>, why: (typeof TURNS)[number]): void {
  if (why === 'disarmed') w.stop();
  if (why === 'cleanup switched off') w.enable(false);
  if (why === 'provider lost') w.tidy(false);
  if (why === 'verdict inputs not live') w.ready(false);
  if (why === 'blessings unreadable') w.keptFails();
  if (why === 'owner blessed') w.keep(new Set([row().owner]));
  if (why === 'owner blessed') w.blessed();
}
test.each(TURNS)('the authorization handed to Core for a move turns to no when %s during the verdict', async why => {
  const w = world();
  const answers: boolean[] = [];
  w.act(async (_path, authorized) => {
    answers.push(await authorized.confirm());
    turn(w, why);
    answers.push(await authorized.confirm());
    return { trashed: false, reason: 'refused by Core' };
  });
  await w.guard.look(w.stopped);
  expect(answers).toEqual([true, false]);
});
test.each(TURNS.filter(why => why !== 'owner blessed'))(
  'the authorization handed to Core for a purge turns to no when %s',
  async why => {
    const w = world();
    const answers: boolean[] = [];
    w.purgeAsk(async authorized => {
      answers.push(await authorized.confirm());
      turn(w, why);
      answers.push(await authorized.confirm());
    });
    await w.guard.look(w.stopped);
    expect(answers).toEqual([true, false]);
  },
);

test.each(TURNS.filter(why => why !== 'blessings unreadable'))(
  'the synchronous last look turns to no by itself when %s after a good read',
  async why => {
    const w = world();
    const answers: boolean[] = [];
    w.act(async (_path, authorization) => {
      answers.push(authorization.authorized(), await authorization.confirm(), authorization.authorized());
      turn(w, why);
      answers.push(authorization.authorized());
      return { trashed: false, reason: 'refused by Core' };
    });
    await w.guard.look(w.stopped);
    // Never yes before a fresh read has said so.
    expect(answers).toEqual([false, true, true, false]);
  },
);
test('the synchronous last look is a no after a failed read, and when memory cannot be read', async () => {
  const w = world();
  const answers: boolean[] = [];
  let broken = false;
  const guard = new WardenDiskGuard({
    ...w.deps,
    enabledNow: () => {
      if (broken) throw new Error('settings unreadable');
      return true;
    },
  });
  w.act(async (_path, authorization) => {
    await authorization.confirm();
    broken = true;
    answers.push(authorization.authorized(), await authorization.confirm());
    broken = false;
    answers.push(authorization.authorized());
    await authorization.confirm();
    w.keptFails();
    answers.push(await authorization.confirm(), authorization.authorized());
    return { trashed: false, reason: 'refused by Core' };
  });
  await guard.look(w.stopped);
  expect(answers).toEqual([false, false, true, false, false]);
});
