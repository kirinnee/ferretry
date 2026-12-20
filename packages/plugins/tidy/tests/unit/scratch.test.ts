import { describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { ScratchCollector, type ScratchConfig } from '../../daemon/lib/scratch-collector.ts';
import { scratchEligibility } from '../../daemon/lib/scratch-policy.ts';
import { SCRATCH_DEFAULTS, ScratchPlanListSchema } from '../../contract/index.ts';
import { at, HOUR, MemoryFolders, NOW, ROOT, scratchTrash } from './support.ts';

const base = {
  stopped: true,
  stoppedAtMs: NOW - 48 * HOUR,
  newestMtimeMs: NOW - 48 * HOUR,
  nowMs: NOW,
  ttlMs: 24 * HOUR,
  gitWorktree: false,
  sharedWithLive: false,
};

describe('scratch reclamation policy', () => {
  test('reclaims a settled stopped ferret past the wait', () => {
    expect(scratchEligibility(base)).toEqual({ eligible: true });
  });
  test('refuses a ferret that is not stopped', () => {
    expect(scratchEligibility({ ...base, stopped: false }).reason).toBe('not stopped');
  });
  test('refuses one that stopped inside the wait, saying for how long', () => {
    expect(scratchEligibility({ ...base, stoppedAtMs: NOW - 5 * HOUR, newestMtimeMs: NOW - 5 * HOUR })).toEqual({
      eligible: false,
      reason: 'stopped for 5h, under the wait',
    });
  });
  test('refuses one whose files were touched inside the wait', () => {
    expect(scratchEligibility({ ...base, newestMtimeMs: NOW - HOUR }).reason).toBe(
      'a file in the folder changed inside the wait',
    );
  });
  test('refuses a git worktree, and a folder another working ferret shares', () => {
    expect(scratchEligibility({ ...base, gitWorktree: true }).reason).toMatch(/git worktree/u);
    expect(scratchEligibility({ ...base, sharedWithLive: true }).reason).toMatch(/still working/u);
  });
  test('refuses when there is nothing to age from', () => {
    expect(scratchEligibility({ ...base, stoppedAtMs: undefined, newestMtimeMs: undefined }).eligible).toBe(false);
  });
});

function world(config: Partial<ScratchConfig> = {}) {
  const folders = new MemoryFolders();
  const ferrets = new FakeFerrets();
  const { trash, state } = scratchTrash(folders);
  const collector = new ScratchCollector({
    ferrets,
    worktrees: folders,
    nowMs: () => NOW,
    config: () => ({ ...SCRATCH_DEFAULTS, ...config }),
    trash,
    withFolderLease: async (_folder, move) => await move(),
  });
  const stopped = (id: string, folder: string, hoursAgo = 48) =>
    ferrets.add({ id: ferretId(id), state: 'stopped', folder, stateAt: at(NOW - hoursAgo * HOUR) });
  return { folders, ferrets, collector, state, stopped };
}

describe('ScratchCollector', () => {
  test('retains the direct children of an old stopped ferret’s folder without crediting disk space', async () => {
    const { folders, collector, state, stopped } = world();
    stopped('f1', `${ROOT}/f1`);
    folders.dir(`${ROOT}/f1`).file(`${ROOT}/f1/notes.txt`, 100).dir(`${ROOT}/f1/out`).file(`${ROOT}/f1/out/a.bin`, 900);

    const result = await collector.sweep();

    expect(result).toEqual({ ferrets: 1, bytes: 1000, failures: 0 });
    expect(folders.moves.sort()).toEqual([`${ROOT}/f1/notes.txt`, `${ROOT}/f1/out`]);
    expect(folders.nodes.has(`${ROOT}/f1`)).toBe(true);
    expect((await state.read()).reclaimedBytes).toBe(0);
    expect((await state.read()).trash).toHaveLength(2);
  });

  test('a plan explains every refusal and parses as the wire', async () => {
    const { folders, collector, stopped, ferrets } = world();
    stopped('young', `${ROOT}/young`, 2);
    folders.dir(`${ROOT}/young`).file(`${ROOT}/young/x`, 1, NOW - 2 * HOUR);
    stopped('git', `${ROOT}/git`);
    folders.dir(`${ROOT}/git`).file(`${ROOT}/git/.git`, 1).file(`${ROOT}/git/src.ts`, 5);
    stopped('shared', `${ROOT}/shared`);
    ferrets.add({ id: ferretId('busy'), state: 'working', folder: `${ROOT}/shared` });
    folders.dir(`${ROOT}/shared`).file(`${ROOT}/shared/y`, 2);

    const plan = await collector.plan();

    expect(ScratchPlanListSchema.safeParse(plan).success).toBe(true);
    expect(plan.map(p => [String(p.ferret), p.eligible])).toEqual([
      ['git', false],
      ['shared', false],
      ['young', false],
    ]);
    expect(plan.find(p => p.ferret === 'git')?.reason).toMatch(/git worktree/u);
  });

  test('never touches a folder outside the worktrees root, or the root itself', async () => {
    const { folders, collector, stopped } = world();
    stopped('mine', '/home/owner/project');
    stopped('rooted', ROOT);
    folders.file(`${ROOT}/keep`, 5);

    expect(await collector.plan()).toEqual([]);
    expect((await collector.sweep()).ferrets).toBe(0);
    expect(folders.removed).toEqual([]);
  });

  test('a link moves as an entry while its target stays untouched', async () => {
    const { folders, collector, stopped } = world();
    stopped('f1', `${ROOT}/f1`);
    folders.dir(`${ROOT}/f1`).link(`${ROOT}/f1/out`).file(`${ROOT}/f1/note`, 10);
    folders.dir(`${ROOT}/other`).file(`${ROOT}/other/precious`, 7);

    const result = await collector.sweep();

    expect(result).toEqual({ ferrets: 1, bytes: 10, failures: 0 });
    expect(folders.nodes.has(`${ROOT}/other/precious`)).toBe(true);
    expect(folders.moves).toContain(`${ROOT}/f1/out`);
  });

  test('a switched-off sweep does nothing unless forced', async () => {
    const { folders, collector, stopped } = world({ enabled: false });
    stopped('f1', `${ROOT}/f1`);
    folders.dir(`${ROOT}/f1`).file(`${ROOT}/f1/n`, 3);

    expect(await collector.sweep()).toEqual({ ferrets: 0, bytes: 0, failures: 0 });
    expect(await collector.sweep(true)).toEqual({ ferrets: 1, bytes: 3, failures: 0 });
  });

  test('one sweep reclaims from at most perSweep ferrets', async () => {
    const { folders, collector, stopped } = world({ perSweep: 2 });
    for (const id of ['a', 'b', 'c']) {
      stopped(id, `${ROOT}/${id}`);
      folders.dir(`${ROOT}/${id}`).file(`${ROOT}/${id}/n`, 1);
    }
    expect((await collector.sweep()).ferrets).toBe(2);
  });

  test('a ferret folder that cannot be listed is left out of the plan', async () => {
    const { folders, collector, stopped } = world();
    stopped('f1', `${ROOT}/f1`);
    folders.dir(`${ROOT}/f1`).file(`${ROOT}/f1/n`, 3);
    const list = folders.list.bind(folders);
    folders.list = async path => {
      if (path === `${ROOT}/f1`) throw new Error('unreadable');
      return list(path);
    };
    expect(await collector.plan()).toEqual([]);
    expect((await collector.sweep(true)).ferrets).toBe(0);
    expect(folders.removed).toEqual([]);
  });

  test('an unreadable child keeps the entire folder', async () => {
    const { folders, collector, stopped } = world();
    stopped('f1', `${ROOT}/f1`);
    folders.dir(`${ROOT}/f1`).file(`${ROOT}/f1/broken`, 50).file(`${ROOT}/f1/fine`, 7);
    const lstat = folders.lstat;
    folders.lstat = async path => {
      if (path === `${ROOT}/f1/broken`) throw new Error('stat failed');
      return lstat(path);
    };
    const plan = await collector.plan();
    expect(plan[0]?.entries).toEqual([
      { name: 'fine', bytes: 7, kind: 'file' },
      { name: 'broken', bytes: 0, kind: 'file' },
    ]);
    expect(plan[0]!.eligible).toBe(false);
    expect(await collector.sweep()).toEqual({ ferrets: 0, bytes: 0, failures: 0 });
    expect(folders.removed).toEqual([]);
  });

  test('a subfolder that cannot be listed stands on its own size', async () => {
    const { folders, collector, stopped } = world();
    stopped('f1', `${ROOT}/f1`);
    folders.dir(`${ROOT}/f1`).dir(`${ROOT}/f1/out`).file(`${ROOT}/f1/out/a.bin`, 900);
    const list = folders.list.bind(folders);
    folders.list = async path => {
      if (path === `${ROOT}/f1/out`) throw new Error('unreadable');
      return list(path);
    };
    const plan = await collector.plan();
    expect(plan[0]?.entries).toEqual([{ name: 'out', bytes: 0, kind: 'directory' }]);
  });

  test('a name the root no longer resolves at deletion is a failure, and nothing is removed for it', async () => {
    const { folders, collector, stopped } = world();
    stopped('f1', `${ROOT}/f1`);
    folders.dir(`${ROOT}/f1`).file(`${ROOT}/f1/a`, 1).file(`${ROOT}/f1/b`, 2);
    const resolve = folders.resolve.bind(folders);
    const seen = new Set<string>();
    folders.resolve = relative => {
      // the plan resolves each child once; the deletion pass sees the second look at `a` fail
      if (relative === `${ROOT}/f1/a` && seen.has(relative)) return resolve('../escape');
      seen.add(relative);
      return resolve(relative);
    };
    const result = await collector.sweep();
    expect(result).toEqual({ ferrets: 0, bytes: 0, failures: 2 });
    expect(folders.moves).toEqual([]);
  });

  test('a name that vanished before deletion is a failure, and the sweep carries on', async () => {
    const { folders, collector, stopped } = world();
    stopped('f1', `${ROOT}/f1`);
    folders.dir(`${ROOT}/f1`).file(`${ROOT}/f1/a`, 1).file(`${ROOT}/f1/b`, 2);
    const rename = folders.trashRename.bind(folders);
    folders.trashRename = async (from, ...rest) => {
      if (from.endsWith('/a')) throw new Error('gone');
      await rename(from, ...rest);
    };
    expect(await collector.sweep()).toEqual({ ferrets: 1, bytes: 2, failures: 1 });
  });
});

describe('defaults', () => {
  test('are on, a day, twenty ferrets a sweep (today’s)', () => {
    expect(SCRATCH_DEFAULTS).toEqual({ enabled: true, ttlHours: 24, perSweep: 20 });
  });
});

describe('Core-owned descendants stay outside scratch collection', () => {
  test.each([
    '.fy-remove-held',
    'out/deep/.fy-remove-held',
    'out/checkout/.git',
    '.fy-trash',
    'out/.fy-trash/id',
    'out/.FY-TRASH/id',
  ])('keeps the whole folder containing %s', async child => {
    const w = world();
    w.stopped('f1', ROOT + '/f1');
    w.folders.dir(ROOT + '/f1').file(ROOT + '/f1/note', 3);
    const parts = child.split('/');
    let at = ROOT + '/f1';
    for (const part of parts) {
      at += '/' + part;
      w.folders.dir(at);
    }
    w.folders.file(at + '/kept', 5);
    expect((await w.collector.plan())[0]!.eligible).toBe(false);
    expect(await w.collector.sweep()).toEqual({ ferrets: 0, bytes: 0, failures: 0 });
    expect(w.folders.removed).toEqual([]);
    expect(w.folders.nodes.has(at + '/kept')).toBe(true);
  });
});

test('an unreadable descendant keeps the whole scratch folder', async () => {
  const w = world();
  w.stopped('f1', ROOT + '/f1');
  w.folders
    .dir(ROOT + '/f1')
    .dir(ROOT + '/f1/out')
    .file(ROOT + '/f1/out/kept', 5);
  const list = w.folders.list.bind(w.folders);
  w.folders.list = async path => {
    if (path === ROOT + '/f1/out') throw new Error('unreadable');
    return await list(path);
  };
  expect((await w.collector.plan())[0]!.eligible).toBe(false);
  expect((await w.collector.sweep()).ferrets).toBe(0);
  expect(w.folders.removed).toEqual([]);
});

test('trash and its descendants are never collector plans, even with stopped records naming them', async () => {
  const w = world();
  for (const folder of ['.fy-trash', '.fy-trash/old/f1', '.FY-TRASH/old/f1']) {
    w.stopped(folder, `${ROOT}/${folder}`);
    w.folders.dir(`${ROOT}/${folder}`).file(`${ROOT}/${folder}/keep`, 5);
  }
  expect(await w.collector.plan()).toEqual([]);
  expect(await w.collector.sweep(true)).toEqual({ ferrets: 0, bytes: 0, failures: 0 });
  expect(w.folders.moves).toEqual([]);
});

test.each(['revived', 'descendant', 'unknown', 'new-git'])(
  'the final move veto rechecks %s evidence inside the existing folder lease',
  async reason => {
    const w = world();
    w.stopped('f1', `${ROOT}/f1`);
    w.folders.dir(`${ROOT}/f1`).dir(`${ROOT}/f1/cache`).file(`${ROOT}/f1/cache/n`, 5);
    const rename = w.folders.trashRename.bind(w.folders);
    w.folders.trashRename = async (...args) => {
      if (reason === 'revived') w.ferrets.setState(ferretId('f1'), 'working');
      if (reason === 'descendant')
        w.ferrets.add({ id: ferretId('busy'), state: 'working', folder: `${ROOT}/f1/cache` });
      if (reason === 'unknown')
        w.ferrets.list = async () => {
          throw new Error('unreadable');
        };
      if (reason === 'new-git') w.folders.file(`${ROOT}/f1/.git`, 5);
      await rename(...args);
    };
    expect(await w.collector.sweep()).toEqual({ ferrets: 0, bytes: 0, failures: 1 });
    expect(w.folders.nodes.has(`${ROOT}/f1/cache/n`)).toBe(true);
    expect(w.folders.moves).toEqual([]);
  },
);

test('a rejected folder lease preserves all children', async () => {
  const folders = new MemoryFolders().dir(`${ROOT}/f1`).file(`${ROOT}/f1/n`, 5);
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f1'), state: 'stopped', folder: `${ROOT}/f1`, stateAt: at(NOW - 48 * HOUR) });
  const collector = new ScratchCollector({
    ferrets,
    worktrees: folders,
    nowMs: () => NOW,
    config: () => SCRATCH_DEFAULTS,
    trash: scratchTrash(folders).trash,
    withFolderLease: async () => {
      throw new Error('relocation is held');
    },
  });
  expect(await collector.sweep()).toEqual({ ferrets: 0, bytes: 0, failures: 1 });
  expect(folders.moves).toEqual([]);
});
