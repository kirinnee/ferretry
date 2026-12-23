import { describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { ScratchCollector, type ScratchConfig } from '../../daemon/lib/scratch-collector.ts';
import { scratchEligibility } from '../../daemon/lib/scratch-policy.ts';
import { SCRATCH_DEFAULTS, ScratchPlanListSchema } from '../../contract/index.ts';
import { at, HOUR, MemoryFolders, NOW, ROOT } from './support.ts';

const base = {
  stopped: true,
  stoppedAtMs: NOW - 48 * HOUR,
  newestMtimeMs: NOW - 48 * HOUR,
  nowMs: NOW,
  ttlMs: 24 * HOUR,
  gitWorktree: false,
  insideRepository: false,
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
  const recorded: { ferrets: number; bytes: number }[] = [];
  const collector = new ScratchCollector({
    ferrets,
    worktrees: folders,
    nowMs: () => NOW,
    config: () => ({ ...SCRATCH_DEFAULTS, enabled: true, ...config }),
    record: async reclaimed => void recorded.push(reclaimed),
  });
  const stopped = (id: string, folder: string, hoursAgo = 48) =>
    ferrets.add({ id: ferretId(id), state: 'stopped', folder, stateAt: at(NOW - hoursAgo * HOUR) });
  return { folders, ferrets, collector, recorded, stopped };
}

describe('ScratchCollector', () => {
  test('reclaims the direct children of an old stopped ferret’s folder and records the totals', async () => {
    const { folders, collector, recorded, stopped } = world();
    stopped('f1', `${ROOT}/f1`);
    folders.dir(`${ROOT}/f1`).file(`${ROOT}/f1/notes.txt`, 100).dir(`${ROOT}/f1/out`).file(`${ROOT}/f1/out/a.bin`, 900);

    const result = await collector.sweep();

    expect(result).toEqual({ ferrets: 1, bytes: 1000, failures: 0 });
    expect(folders.removed.sort()).toEqual([`${ROOT}/f1/notes.txt`, `${ROOT}/f1/out`]);
    expect(folders.nodes.has(`${ROOT}/f1`)).toBe(true);
    expect(recorded).toEqual([{ ferrets: 1, bytes: 1000 }]);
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

  test('a link is listed but neither followed nor removed, and counts as a failure', async () => {
    const { folders, collector, stopped } = world();
    stopped('f1', `${ROOT}/f1`);
    folders.dir(`${ROOT}/f1`).link(`${ROOT}/f1/out`).file(`${ROOT}/f1/note`, 10);
    folders.dir(`${ROOT}/other`).file(`${ROOT}/other/precious`, 7);

    const result = await collector.sweep();

    expect(result).toEqual({ ferrets: 1, bytes: 10, failures: 1 });
    expect(folders.nodes.has(`${ROOT}/other/precious`)).toBe(true);
    expect(folders.nodes.has(`${ROOT}/f1/out`)).toBe(true);
  });

  test('keeps a folder inside a repository: a parent holds .git, a file or a folder, even when forced', async () => {
    const { folders, collector, stopped } = world();
    stopped('sub', `${ROOT}/p/repo/feature/packages/app`);
    folders
      .dir(`${ROOT}/p/repo/feature`)
      .file(`${ROOT}/p/repo/feature/.git`, 1)
      .dir(`${ROOT}/p/repo/feature/packages/app`)
      .file(`${ROOT}/p/repo/feature/packages/app/edited.ts`, 9);
    expect((await collector.plan())[0]?.reason).toMatch(/inside a git repository/u);
    expect(await collector.sweep(true)).toEqual({ ferrets: 0, bytes: 0, failures: 0 });
    expect(folders.removed).toEqual([]);
  });

  test('keeps a folder when a parent cannot be read', async () => {
    const { folders, collector, stopped } = world();
    stopped('sub', `${ROOT}/p/q`);
    folders.dir(`${ROOT}/p/q`).file(`${ROOT}/p/q/n`, 3);
    const list = folders.list.bind(folders);
    folders.list = async path => {
      if (path === `${ROOT}/p`) throw new Error('EACCES');
      return await list(path);
    };
    expect(await collector.sweep(true)).toEqual({ ferrets: 0, bytes: 0, failures: 0 });
    expect(folders.removed).toEqual([]);
  });

  test('keeps a folder when what is at a parent cannot be looked at', async () => {
    const { folders, collector, stopped } = world();
    stopped('s', `${ROOT}/p/q`);
    folders.dir(`${ROOT}/p`).dir(`${ROOT}/p/q`).file(`${ROOT}/p/q/n`, 3);
    const lstat = folders.lstat.bind(folders);
    folders.lstat = async path => {
      if (path === `${ROOT}/p`) throw new Error('EACCES');
      return await lstat(path);
    };
    expect(await collector.sweep(true)).toEqual({ ferrets: 0, bytes: 0, failures: 0 });
    expect(folders.removed).toEqual([]);
  });

  test('keeps a folder holding a bare repository, and a live ferret above or below it keeps it too', async () => {
    const bare = world();
    bare.stopped('b', `${ROOT}/b`);
    bare.folders.dir(`${ROOT}/b`).dir(`${ROOT}/b/m`);
    for (const name of ['HEAD', 'objects', 'refs']) bare.folders.file(`${ROOT}/b/m/${name}`, 1);
    expect(await bare.collector.sweep(true)).toEqual({ ferrets: 0, bytes: 0, failures: 0 });

    for (const live of [`${ROOT}/p`, `${ROOT}/p/q/deep`]) {
      const { folders, ferrets, collector, stopped } = world();
      stopped('s', `${ROOT}/p/q`);
      ferrets.add({ id: ferretId('lead'), state: 'working', folder: live });
      folders.dir(`${ROOT}/p/q`).file(`${ROOT}/p/q/n`, 3);
      expect(await collector.sweep(true)).toEqual({ ferrets: 0, bytes: 0, failures: 0 });
      expect(folders.removed).toEqual([]);
    }
  });

  test('looks again right before deleting: a repository or a ferret that appeared after the plan keeps the folder', async () => {
    const { folders, ferrets, stopped } = world();
    stopped('s', `${ROOT}/p/q`);
    folders.dir(`${ROOT}/p/q`).file(`${ROOT}/p/q/n`, 3);
    let reads = 0;
    const list = ferrets.list.bind(ferrets);
    const late = new ScratchCollector({
      ferrets: {
        list: async () => {
          reads += 1;
          if (reads === 2) ferrets.add({ id: ferretId('lead'), state: 'working', folder: `${ROOT}/p` });
          return await list();
        },
      },
      worktrees: folders,
      nowMs: () => NOW,
      config: () => ({ ...SCRATCH_DEFAULTS, enabled: true }),
      record: async () => undefined,
    });
    expect(await late.sweep(true)).toEqual({ ferrets: 0, bytes: 0, failures: 0 });
    expect(folders.removed).toEqual([]);
    expect(reads).toBe(2);
  });

  test('looks at the parents again right before deleting: a .git that appeared in a parent after the plan keeps the folder', async () => {
    const { folders, collector, stopped } = world();
    stopped('s', `${ROOT}/p/q`);
    folders.dir(`${ROOT}/p`).dir(`${ROOT}/p/q`).file(`${ROOT}/p/q/n`, 3);
    const list = folders.list.bind(folders);
    let parentReads = 0;
    folders.list = async path => {
      const names = await list(path);
      if (path !== `${ROOT}/p`) return names;
      parentReads += 1;
      // the plan reads the parent once; the look right before the act is the second read, and now a repository is there
      return parentReads >= 2 ? [...names, '.git'] : names;
    };
    expect(await collector.sweep(true)).toEqual({ ferrets: 0, bytes: 0, failures: 0 });
    expect(folders.removed).toEqual([]);
    expect(parentReads).toBe(2);
  });

  test('looks inside the folder again before deleting: a .git, a new file or a fresh edit that appeared after the plan keeps it', async () => {
    for (const change of ['git', 'added', 'fresh']) {
      const { folders, ferrets, stopped } = world();
      stopped('s', `${ROOT}/p/q`);
      folders.dir(`${ROOT}/p/q`).file(`${ROOT}/p/q/n`, 3);
      let reads = 0;
      const list = ferrets.list.bind(ferrets);
      const late = new ScratchCollector({
        ferrets: {
          list: async () => {
            reads += 1;
            if (reads === 2) {
              if (change === 'git') folders.file(`${ROOT}/p/q/.git`, 1);
              if (change === 'added') folders.file(`${ROOT}/p/q/new.ts`, 5);
              if (change === 'fresh') folders.file(`${ROOT}/p/q/n`, 3, NOW);
            }
            return await list();
          },
        },
        worktrees: folders,
        nowMs: () => NOW,
        config: () => ({ ...SCRATCH_DEFAULTS, enabled: true }),
        record: async () => undefined,
      });
      expect(await late.sweep(true)).toEqual({ ferrets: 0, bytes: 0, failures: 0 });
      expect(folders.removed).toEqual([]);
    }
  });

  test('keeps a folder that sits behind a link, or is one: the recorded path is not where its files are', async () => {
    const behind = world();
    behind.stopped('s', `${ROOT}/ln/packages/app`);
    behind.folders.link(`${ROOT}/ln`).dir(`${ROOT}/ln/packages/app`).file(`${ROOT}/ln/packages/app/new.ts`, 4);
    expect(await behind.collector.sweep(true)).toEqual({ ferrets: 0, bytes: 0, failures: 0 });
    expect(behind.folders.removed).toEqual([]);

    const itself = world();
    itself.stopped('s', `${ROOT}/ln`);
    itself.folders.link(`${ROOT}/ln`).file(`${ROOT}/ln/new.ts`, 4);
    expect(await itself.collector.sweep(true)).toEqual({ ferrets: 0, bytes: 0, failures: 0 });
    expect(itself.folders.removed).toEqual([]);
  });

  test('a folder with no repository above or around it is still reclaimed, forced or not', async () => {
    const { folders, collector, stopped } = world();
    stopped('f', `${ROOT}/p/q`);
    folders.dir(`${ROOT}/p/q`).file(`${ROOT}/p/q/n`, 3);
    expect(await collector.sweep(true)).toEqual({ ferrets: 1, bytes: 3, failures: 0 });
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
    const seen = new Map<string, number>();
    folders.resolve = relative => {
      // the plan resolves each child once and the look right before the act once more; the deletion pass sees the third look at `a` fail
      const looks = (seen.get(relative) ?? 0) + 1;
      seen.set(relative, looks);
      if (relative === `${ROOT}/f1/a` && looks >= 3) return resolve('../escape');
      return resolve(relative);
    };
    const result = await collector.sweep();
    expect(result).toEqual({ ferrets: 1, bytes: 2, failures: 1 });
    expect(folders.removed).toEqual([`${ROOT}/f1/b`]);
  });

  test('a name that vanished before deletion is a failure, and the sweep carries on', async () => {
    const { folders, collector, stopped } = world();
    stopped('f1', `${ROOT}/f1`);
    folders.dir(`${ROOT}/f1`).file(`${ROOT}/f1/a`, 1).file(`${ROOT}/f1/b`, 2);
    const remove = folders.remove.bind(folders);
    folders.remove = async path => {
      if (path.endsWith('/a')) throw new Error('gone');
      await remove(path);
    };
    expect(await collector.sweep()).toEqual({ ferrets: 1, bytes: 2, failures: 1 });
  });
});

describe('defaults', () => {
  test('are OFF, a day, twenty ferrets a sweep (off since 23 Dec: a sweep can not yet tell a worktree subfolder)', () => {
    expect(SCRATCH_DEFAULTS).toEqual({ enabled: false, ttlHours: 24, perSweep: 20 });
  });
});

describe('Core-owned descendants stay outside scratch collection', () => {
  test.each(['.fy-remove-held', 'out/deep/.fy-remove-held', 'out/checkout/.git'])(
    'keeps the whole folder containing %s',
    async child => {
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
    },
  );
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

test.each(['.fy-remove-owned/f1', 'group/.fy-remove-owned/f1'])(
  'never plans a candidate inside a Core quarantine component: %s',
  async relative => {
    const w = world();
    const folder = `${ROOT}/${relative}`;
    w.stopped('f1', folder);
    w.folders.dir(folder).file(`${folder}/keep`, 5);
    expect(await w.collector.plan()).toEqual([]);
    expect(await w.collector.sweep()).toEqual({ ferrets: 0, bytes: 0, failures: 0 });
    expect(w.folders.removed).toEqual([]);
  },
);

test('reclamation refuses a quarantined candidate even if a stale plan hands it over', async () => {
  const w = world();
  w.stopped('f1', `${ROOT}/f1`);
  w.folders.dir(`${ROOT}/f1`).file(`${ROOT}/f1/keep`, 5);
  const plan = (await w.collector.plan())[0]!;
  const held = `${ROOT}/.fy-remove-owned/f1`;
  w.folders.dir(held).file(`${held}/keep`, 5);
  w.collector.plan = async () => [{ ...plan, directory: held }];
  expect(await w.collector.sweep()).toEqual({ ferrets: 0, bytes: 0, failures: 1 });
  expect(w.folders.nodes.has(`${held}/keep`)).toBe(true);
  expect(w.folders.removed).toEqual([]);
});
