import { expect, test } from 'bun:test';
import type { TrashAuthorization } from '@ferretry/core-ferrets/contract';
import { WardenScratchGuard } from '../../daemon/lib/scratch-guard.ts';

type Candidate = { path: string; owner: string; endedAt: string };
const row = (n = 0): Candidate => ({
  path: `/tmp/claude-1000/s/${String(n).padStart(12, '0')}`,
  owner: `ended-${n}`,
  endedAt: '2026-12-01T00:00:00.000Z',
});

function world() {
  let enabled = true;
  let stopped = false;
  let blessings = 0;
  let kept = new Set<string>();
  let keptFails = false;
  let rows: readonly Candidate[] = [row()];
  const log: string[] = [];
  const records: { folder: string; trashed: boolean; reason: string }[] = [];
  let move = async (_request: Candidate, _authorized: TrashAuthorization) => ({ expiresAt: 'later' });
  let purge = async (_authorized: TrashAuthorization): Promise<void> => undefined;
  let recording = async (_authorized: TrashAuthorization): Promise<void> => undefined;
  const deps: ConstructorParameters<typeof WardenScratchGuard>[0] = {
    enabled: async () => enabled,
    enabledNow: () => enabled,
    blessingRevision: () => blessings,
    ferrets: {
      recordScratch: async authorized => {
        log.push('record');
        await recording(authorized);
      },
      scratchTrashCandidates: async () => {
        log.push('read');
        return rows;
      },
      trashScratch: async (request, authorized) => {
        log.push(`move ${request.path}`);
        return (await move(request, authorized)) as never;
      },
      purgeScratch: async authorized => {
        log.push('purge');
        await purge(authorized);
      },
    },
    kept: async () => {
      if (keptFails) throw new Error('blessings damaged');
      return kept;
    },
    record: (folder, result) => records.push({ folder, ...result }),
  };
  return {
    guard: new WardenScratchGuard(deps),
    deps,
    log,
    records,
    stopped: () => stopped,
    enable: (value: boolean) => {
      enabled = value;
    },
    stop: () => {
      stopped = true;
    },
    bless: (...owners: string[]) => {
      kept = new Set(owners);
      blessings += 1;
    },
    keptFails: () => {
      keptFails = true;
    },
    holds: (...owners: string[]) => {
      const ferrets = deps.ferrets as unknown as Record<string, unknown>;
      ferrets.listTrashedScratch = async () => owners.map(owner => ({ path: `/held/${owner}`, owner }));
      ferrets.restoreScratch = async (path: string) => {
        log.push(`restore ${path}`);
      };
    },
    rows: (next: readonly Candidate[]) => {
      rows = next;
    },
    onMove: (next: typeof move) => {
      move = next;
    },
    onPurge: (next: typeof purge) => {
      purge = next;
    },
    onRecord: (next: typeof recording) => {
      recording = next;
    },
  };
}

test('records, purges what is old, then moves each listed folder once, in that order', async () => {
  const w = world();
  await w.guard.look(w.stopped);
  expect(w.log).toEqual(['record', 'purge', 'read', `move ${row().path}`]);
  expect(w.records).toEqual([{ folder: row().path, trashed: true, reason: 'held until later' }]);
});

test('switched off, stopped, or no scratch cleanup in Core: nothing is asked of Core', async () => {
  const off = world();
  off.enable(false);
  await off.guard.look(off.stopped);
  const stopped = world();
  stopped.stop();
  await stopped.guard.look(stopped.stopped);
  const missing = world();
  (missing.deps.ferrets as { scratchTrashCandidates?: unknown }).scratchTrashCandidates = undefined;
  await missing.guard.look(missing.stopped);
  expect([off.log, stopped.log, missing.log]).toEqual([[], [], []]);
});

test('a blessed owner is never moved, and a blessing list that cannot be read moves nothing', async () => {
  const blessed = world();
  blessed.bless('ended-0');
  await blessed.guard.look(blessed.stopped);
  expect(blessed.log).not.toContain(`move ${row().path}`);
  const unreadable = world();
  unreadable.keptFails();
  await unreadable.guard.look(unreadable.stopped).catch(() => undefined);
  expect(unreadable.log.some(line => line.startsWith('move'))).toBe(false);
});

test('a folder held for an owner blessed meanwhile is put back before the purge', async () => {
  const w = world();
  w.holds('ended-0', 'other');
  w.bless('ended-0');
  await w.guard.look(w.stopped);
  expect(w.log.slice(0, 3)).toEqual(['record', 'restore /held/ended-0', 'purge']);
  const none = world();
  none.holds('ended-0');
  await none.guard.look(none.stopped);
  expect(none.log).not.toContain('restore /held/ended-0');
});

test('Core is handed an authorization that says no once the switch is off or Warden stops, and for a blessed owner', async () => {
  const w = world();
  let asked: TrashAuthorization | undefined;
  w.onMove(async (_request, authorized) => {
    asked = authorized;
    return { expiresAt: 'later' };
  });
  await w.guard.look(w.stopped);
  expect(await asked!.confirm()).toBe(true);
  expect(asked!.authorized()).toBe(true);
  w.enable(false);
  expect(asked!.authorized()).toBe(false);
  expect(await asked!.confirm()).toBe(false);
  expect(asked!.authorized()).toBe(false);
  w.enable(true);
  expect(await asked!.confirm()).toBe(true);
  // A blessing written after the last read stops the very next synchronous look.
  w.bless('ended-0');
  expect(asked!.authorized()).toBe(false);
  expect(await asked!.confirm()).toBe(false);
  w.bless();
  expect(await asked!.confirm()).toBe(true);
  w.stop();
  expect(asked!.authorized()).toBe(false);
  expect(await asked!.confirm()).toBe(false);
});

test('an authorization that has not been confirmed, or whose read fails, is a no', async () => {
  const w = world();
  let asked: TrashAuthorization | undefined;
  w.onPurge(async authorized => {
    asked = authorized;
  });
  await w.guard.look(w.stopped);
  expect(asked!.authorized()).toBe(false);
  w.keptFails();
  expect(await asked!.confirm()).toBe(false);
  const broken = world();
  let wrong: TrashAuthorization | undefined;
  broken.onPurge(async authorized => {
    wrong = authorized;
  });
  await broken.guard.look(broken.stopped);
  (broken.deps as { enabledNow: () => boolean }).enabledNow = () => {
    throw new Error('settings unreadable');
  };
  // The settings cannot be read synchronously: even a good read of everything else ends in no.
  expect(await wrong!.confirm()).toBe(false);
  expect(wrong!.authorized()).toBe(false);
});

test('a failing recording or purge does not stop the moves, and says so for a purge', async () => {
  const w = world();
  w.onRecord(async () => {
    throw new Error('no transcript');
  });
  w.onPurge(async () => {
    throw new Error('row unavailable');
  });
  await w.guard.look(w.stopped);
  expect(w.log).toContain(`move ${row().path}`);
  expect(w.records[0]).toEqual({
    folder: '',
    trashed: false,
    reason: 'Scratch trash could not be read this time; kept',
  });
});

test('a folder that cannot be moved is recorded as kept and the next one is still tried', async () => {
  const w = world();
  w.rows([row(0), row(1)]);
  w.onMove(async request => {
    if (request.path === row(0).path) throw new Error('refused');
    return { expiresAt: 'later' };
  });
  await w.guard.look(w.stopped);
  expect(w.records.map(record => record.trashed)).toEqual([false, true]);
});

test('switched off between two folders: the second is never handed over', async () => {
  const w = world();
  w.rows([row(0), row(1)]);
  w.onMove(async () => {
    w.enable(false);
    return { expiresAt: 'later' };
  });
  await w.guard.look(w.stopped);
  expect(w.log.filter(line => line.startsWith('move'))).toEqual([`move ${row(0).path}`]);
});

test('at most 25 folders an hour, and the next look carries on after the last one tried', async () => {
  const w = world();
  w.rows(Array.from({ length: 30 }, (_, index) => row(index)));
  await w.guard.look(w.stopped);
  expect(w.log.filter(line => line.startsWith('move'))).toHaveLength(25);
  w.log.length = 0;
  await w.guard.look(w.stopped);
  const moved = w.log.filter(line => line.startsWith('move'));
  expect(moved[0]).toBe(`move ${row(25).path}`);
  expect(moved).toHaveLength(25);
});

test('one look at a time; a look asked for while one runs is dropped, and drain waits for it', async () => {
  const w = world();
  let release!: () => void;
  w.onPurge(async () => {
    await new Promise<void>(resolve => {
      release = resolve;
    });
  });
  const first = w.guard.look(w.stopped);
  for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
  await w.guard.look(w.stopped);
  expect(w.log.filter(line => line === 'record')).toHaveLength(1);
  const drained = w.guard.drain();
  release();
  await first;
  await drained;
  await w.guard.drain();
});
