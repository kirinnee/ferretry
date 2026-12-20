import { expect, test } from 'bun:test';
import type { FencedPath } from '@ferretry/kernel/contract';
import type { Housekeeping } from '../../contract/index.ts';
import { ScratchTrash, type ScratchTrashState } from '../../daemon/lib/scratch-trash.ts';
import { MemoryFolders, NOW, ROOT } from './support.ts';

const WEEK = 7 * 24 * 3_600_000;

class Journal implements ScratchTrashState {
  value: Housekeeping = { format: 2, trash: [], reclaimedBytes: 0, reclaimedFerrets: 0 };
  beforeWrite: (next: Housekeeping) => void = () => {};
  async read() {
    return structuredClone(this.value);
  }
  async update(edit: (state: Housekeeping) => Housekeeping) {
    const next = edit(structuredClone(this.value));
    this.beforeWrite(next);
    this.value = structuredClone(next);
  }
}
function world() {
  const folders = new MemoryFolders().dir(`${ROOT}/f1`).dir(`${ROOT}/f1/cache`).file(`${ROOT}/f1/cache/n`, 9);
  const state = new Journal();
  let now = NOW,
    seed = 0,
    inUse: boolean | undefined = false;
  let yielded = () => {};
  const trash = new ScratchTrash({
    folders,
    state,
    nowMs: () => now,
    seed: () => String(++seed),
    inUse: async () => inUse,
    withFolderLease: async (_folder, run) => await run(),
    cooperate: async () => {
      yielded();
    },
    monotonicMs: () => 0,
  });
  const move = (before = async () => {}) => trash.move(`${ROOT}/f1/cache` as FencedPath, 'f1', 9, before);
  return {
    folders,
    state,
    trash,
    move,
    time: (at: number) => {
      now = at;
    },
    busy: (value: boolean | undefined) => {
      inUse = value;
    },
    onYield: (run: () => void) => {
      yielded = run;
    },
  };
}

test('records before rename, preserves all children for seven days, and credits actual purge once', async () => {
  const w = world();
  w.folders.link(`${ROOT}/f1/cache/link`).dir(`${ROOT}/other`).file(`${ROOT}/other/keep`, 25);
  await w.move(async () => {
    expect(w.state.value.trash[0]?.phase).toBe('moving');
    expect(w.folders.nodes.has(`${ROOT}/f1/cache/n`)).toBe(true);
  });
  const row = w.state.value.trash[0]!;
  expect(row.batch).toMatch(/^\d{13}-[a-f0-9]{32}$/u);
  expect(w.folders.nodes.has(`${ROOT}/.fy-trash/${row.batch}/f1/cache/n`)).toBe(true);
  expect(w.state.value.reclaimedBytes).toBe(0);
  w.time(NOW + WEEK - 1);
  await w.trash.purge();
  expect(w.folders.removed).toEqual([]);
  w.time(NOW + WEEK);
  await w.trash.purge();
  await w.trash.purge();
  expect(w.state.value).toMatchObject({ trash: [], reclaimedBytes: 9, reclaimedFerrets: 1 });
  expect(w.folders.nodes.has(`${ROOT}/other/keep`)).toBe(true);
});

test('an interrupted rename gets a full seven days from recovery, never from an old intended timestamp', async () => {
  const w = world();
  w.state.beforeWrite = next => {
    if (next.trash[0]?.phase === 'held') throw new Error('power cut');
  };
  await expect(w.move()).rejects.toThrow('power cut');
  expect(w.state.value.trash[0]?.phase).toBe('moving');
  w.state.beforeWrite = () => {};
  w.time(NOW + 2 * WEEK);
  await w.trash.purge();
  expect(w.state.value.trash[0]).toMatchObject({ phase: 'held', retainedAt: NOW + 2 * WEEK });
  await w.trash.purge();
  expect(w.folders.removed).toEqual([]);
  w.time(NOW + 3 * WEEK);
  await w.trash.purge();
  expect(w.state.value.trash).toEqual([]);
});

test('a refused move leaves the source and never authorizes purging an uncertain wrapper', async () => {
  const w = world();
  await expect(
    w.move(async () => {
      throw new Error('owner revived');
    }),
  ).rejects.toThrow('owner revived');
  w.time(NOW + 10 * WEEK);
  await w.trash.purge();
  expect(w.state.value.trash[0]?.phase).toBe('moving');
  expect(w.folders.nodes.has(`${ROOT}/f1/cache/n`)).toBe(true);
  expect(w.folders.removed).toEqual([]);
});

test('restart after deletion but before atomic accounting credits the completed batch only once', async () => {
  const w = world();
  await w.move();
  w.time(NOW + WEEK);
  w.state.beforeWrite = next => {
    if (next.trash.length === 0) throw new Error('counter commit failed');
  };
  await expect(w.trash.purge()).rejects.toThrow('counter commit failed');
  expect(w.state.value).toMatchObject({ reclaimedBytes: 0, trash: [{ phase: 'purging' }] });
  w.state.beforeWrite = () => {};
  await w.trash.purge();
  await w.trash.purge();
  expect(w.state.value).toMatchObject({ reclaimedBytes: 9, reclaimedFerrets: 1, trash: [] });
});

test.each([
  'busy',
  'unknown',
  'identity',
  'child-identity',
  'added-sibling',
  'git',
  'fresh-file',
  'fresh-directory',
  'unreadable',
  'bad-time',
  'bad-relative',
])('retains %s evidence without deleting or crediting', async reason => {
  const w = world();
  await w.move();
  const row = w.state.value.trash[0]!;
  const batch = `${ROOT}/.fy-trash/${row.batch}`;
  const child = `${batch}/f1/cache`;
  w.time(NOW + WEEK);
  if (reason === 'busy') w.busy(true);
  if (reason === 'unknown') w.busy(undefined);
  if (reason === 'identity') w.folders.dir(batch);
  if (reason === 'child-identity') w.folders.dir(child);
  if (reason === 'added-sibling') w.folders.file(`${batch}/precious`, 99);
  if (reason === 'git') w.folders.file(`${child}/.git`, 1);
  if (reason === 'fresh-file') w.folders.file(`${child}/new`, 1, NOW + 1);
  if (reason === 'fresh-directory') w.folders.dir(`${child}/new`, NOW + 1);
  if (reason === 'unreadable')
    w.folders.list = async () => {
      throw new Error('unreadable');
    };
  if (reason === 'bad-time') row.createdAt -= 1;
  if (reason === 'bad-relative') row.relative = '../precious';
  await w.trash.purge();
  expect(w.folders.removed).toEqual([]);
  expect(w.state.value.reclaimedBytes).toBe(0);
  expect(w.state.value.trash).toHaveLength(1);
});

test('keeps unknown trash names and refuses a later clock moving backwards', async () => {
  const w = world();
  w.folders.dir(`${ROOT}/.fy-trash/unknown`).file(`${ROOT}/.fy-trash/unknown/keep`, 4);
  await w.move();
  w.time(NOW - 1);
  await w.trash.purge();
  expect(w.folders.removed).toEqual([]);
  expect(w.folders.nodes.has(`${ROOT}/.fy-trash/unknown/keep`)).toBe(true);
});

test('partial native purge is resumable while preserving a newly busy remainder', async () => {
  const w = world();
  await w.move();
  w.time(NOW + WEEK);
  const remove = w.folders.remove.bind(w.folders);
  w.folders.remove = async (path, options) => {
    await options?.beforeDelete?.();
    w.folders.nodes.delete(`${path}/f1/cache/n`);
    throw new Error('native deletion interrupted');
  };
  await w.trash.purge();
  expect(w.state.value.trash[0]?.phase).toBe('purging');
  expect(w.state.value.reclaimedBytes).toBe(0);
  w.folders.remove = remove;
  w.busy(true);
  await w.trash.purge();
  expect(w.state.value.trash).toHaveLength(1);
  w.busy(false);
  await w.trash.purge();
  expect(w.state.value.trash).toEqual([]);
});

test.each(['owner', 'clock', 'record', 'container', 'new-git'])(
  'rechecks %s after releasing and reacquiring a long purge lease',
  async changed => {
    const w = world();
    for (let entry = 0; entry < 300; entry += 1) w.folders.file(`${ROOT}/f1/cache/file-${entry}`, 1);
    await w.move();
    const row = w.state.value.trash[0]!;
    const container = `${ROOT}/.fy-trash/${row.batch}`;
    w.time(NOW + WEEK);
    w.onYield(() => {
      if (changed === 'owner') w.busy(true);
      if (changed === 'clock') w.time(NOW);
      if (changed === 'record') w.state.value.trash[0]!.bytes += 1;
      if (changed === 'container') w.folders.dir(container);
      if (changed === 'new-git') w.folders.file(`${container}/f1/cache/.git`, 1);
    });
    await w.trash.purge();
    expect(w.state.value.trash[0]?.phase).toBe('purging');
    expect(w.state.value.reclaimedBytes).toBe(0);
    expect(w.folders.nodes.has(container)).toBe(true);
    expect(w.folders.removed).toEqual([]);
  },
);

test('missing or reserved sources, unreadable records and failed record writes never move anything', async () => {
  const w = world();
  for (const path of ['f1/missing', '.fy-trash/f1', 'f1/.git', 'f1/../cache'])
    await expect(w.trash.move(`${ROOT}/${path}` as FencedPath, 'f1', 9, async () => {})).rejects.toThrow();
  w.state.beforeWrite = () => {
    throw new Error('disk full');
  };
  await expect(w.move()).rejects.toThrow('disk full');
  expect(w.folders.nodes.has(`${ROOT}/f1/cache/n`)).toBe(true);
  expect(w.folders.moves).toEqual([]);
});

test('an invalid clock refuses before creating a move record', async () => {
  const w = world();
  w.time(Number.NaN);
  await expect(w.move()).rejects.toThrow('clock is invalid');
  expect(w.state.value.trash).toEqual([]);
  expect(w.folders.moves).toEqual([]);
});

test('an unreadable purge clock cannot skip the seven-day wait', async () => {
  const w = world();
  await w.move();
  w.time(Number.NaN);
  await w.trash.purge();
  expect(w.folders.removed).toEqual([]);
  expect(w.state.value.trash).toHaveLength(1);
});

test('a journal row removed at the rename boundary cannot be silently recreated as held', async () => {
  const w = world();
  await expect(
    w.move(async () => {
      w.state.value.trash = [];
    }),
  ).rejects.toThrow('record changed');
  expect(w.state.value.trash).toEqual([]);
  w.time(NOW + WEEK);
  await w.trash.purge();
  expect(w.folders.removed).toEqual([]);
});
