/**
 * The project file index over a FAKE held root (&F6061 U5 review R1): what a real disk cannot be made to do on demand —
 * a folder on another device, a capped listing that misses `.git`, a pin that takes longer than the whole budget.
 */
import { describe, expect, test } from 'bun:test';
import { FsError, type HeldRoot } from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';
import {
  buildProjectIndex,
  DEFAULT_PROJECT_INDEX_LIMITS,
  type ProjectIndexDeps,
} from '../../../daemon/features/files/build.ts';
import { GitTimedOut, type FolderPins } from '../../../daemon/features/files/pins.ts';

interface Node {
  readonly type: 'dir' | 'file';
  readonly dev?: bigint;
}

interface Disk {
  readonly nodes: Map<string, Node>;
  /** Folders whose listing says "more than I named", with the names it did name. */
  readonly capped: Map<string, readonly string[]>;
  /** Names the held root refuses to open for a reason that is not "not there". */
  readonly refused: Set<string>;
  /** Every path the held root was asked to open, in order. */
  readonly asked: string[];
}

const dir = (dev = 1n): Node => ({ type: 'dir', dev });
const file = (): Node => ({ type: 'file' });

/** A disk from a map of relative path to node; the held folder itself (`''`) is on device 1. */
const disk = (nodes: Readonly<Record<string, Node>>): Disk => ({
  nodes: new Map<string, Node>([['', dir()], ...Object.entries(nodes)]),
  capped: new Map(),
  refused: new Set(),
  asked: [],
});

const parentOf = (rel: string): string => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');

function heldRoot(world: Disk, rootReal = '/p'): HeldRoot {
  const identity = (node: Node) => ({ dev: node.dev ?? 1n, ino: 1n, ctimeNs: 0n, mode: 0 });
  return {
    rootReal,
    policyCwd: 'cwd',
    fenced: async (rels: readonly string[]) => rels.map(() => false),
    open: async (rel: string, options?: { readonly wantDirectory?: boolean }) => {
      world.asked.push(rel);
      if (world.refused.has(rel)) throw new FsError('denied', 'refused');
      const node = world.nodes.get(rel);
      if (node === undefined) throw new FsError('not_found', 'not there');
      if (options?.wantDirectory === true && node.type !== 'dir') throw new FsError('not_a_directory', 'not a folder');
      return {
        metadata: { type: node.type },
        canonical: rel,
        identities: [identity(node)],
        read: async () => new Uint8Array(),
        list: async () => {
          const named = world.capped.get(rel);
          const entries = [...world.nodes.entries()]
            .filter(([path]) => path !== '' && parentOf(path) === rel)
            .filter(([path]) => named === undefined || named.includes(path.slice(rel === '' ? 0 : rel.length + 1)))
            .map(([path, child]) => ({ name: path.slice(rel === '' ? 0 : rel.length + 1), type: child.type }));
          return { entries, truncated: named !== undefined };
        },
        close: async () => undefined,
      };
    },
    probe: () => ({
      classify: async (rels: readonly string[]) =>
        rels.map(rel => (world.nodes.get(rel)?.type === 'file' ? 'file' : 'unsupported')),
      close: async () => undefined,
    }),
    close: async () => undefined,
  } as unknown as HeldRoot;
}

interface Setup {
  readonly pins?: Partial<FolderPins>;
  readonly git?: ProjectIndexDeps['git'];
  readonly nowMs?: () => number;
  readonly limits?: ProjectIndexDeps['limits'];
  readonly breathe?: () => Promise<void>;
}

const NOT_A_REPO: ProjectIndexDeps['git'] = {
  isInsideWorkTree: async () => false,
  listFiles: async () => ({ paths: [], truncated: false }),
};

/** `below` as the kernel pins answer it: the setup's own `descendant` verdict, then the device of the folder held open. */
const pinsOf = (world: Disk, over: Partial<FolderPins> = {}): FolderPins => {
  const pins: FolderPins = {
    project: async () => ({ ok: true, root: heldRoot(world) }),
    nested: async (path: string) => ({ ok: true, root: heldRoot(world, path) }),
    descendant: async () => undefined,
    below: async (root, rel) => {
      const refusal = await pins.descendant(`${root.rootReal}/${rel}`);
      if (refusal !== undefined) return { refusal };
      const target = await root.open(rel, { wantDirectory: true }).catch(() => undefined);
      const device = target?.identities.at(-1)?.dev.toString();
      return device === undefined ? { refusal: 'unreadable' } : { device };
    },
    ...over,
  };
  return pins;
};

const build = (world: Disk, setup: Setup = {}) =>
  buildProjectIndex('/p', {
    pins: async () => pinsOf(world, setup.pins),
    git: setup.git ?? NOT_A_REPO,
    nowMs: setup.nowMs ?? (() => 0),
    ...(setup.limits === undefined ? {} : { limits: setup.limits }),
    ...(setup.breathe === undefined ? {} : { breathe: setup.breathe }),
    instant: () => '2026-11-22T00:00:00.000Z' as Instant,
  } as unknown as ProjectIndexDeps);

const paths = (index: { readonly files: readonly { readonly path: string }[] }) => index.files.map(f => f.path);
const skip = (
  index: { readonly summary: { readonly skipped: readonly { reason: string; count: number }[] } },
  reason: string,
) => index.summary.skipped.find(row => row.reason === reason)?.count ?? 0;

describe('the harness homes are secret only directly in the home folder', () => {
  const world = () =>
    disk({
      '.claude': dir(),
      '.claude/skills': dir(),
      '.claude/skills/x.md': file(),
      '.claude/.credentials.json': file(),
      'a.txt': file(),
    });
  /** A repository: Git names every tracked file, dot-folders included (the plain walk never enters one). */
  const git: ProjectIndexDeps['git'] = {
    isInsideWorkTree: async () => true,
    listFiles: async () => ({
      paths: ['.claude/skills/x.md', '.claude/.credentials.json', 'a.txt'],
      truncated: false,
    }),
  };

  test('a repository (home elsewhere) lists its own .claude/ files, never its sign-in file', async () => {
    const index = await build(world(), { git, pins: { home: '/h' } });

    expect(paths(index)).toContain('.claude/skills/x.md');
    expect(paths(index)).not.toContain('.claude/.credentials.json');
    expect(index.base).toEqual({ root: '/p', home: '/h' });
  });

  test('the home folder itself holds back everything under .claude/', async () => {
    const index = await build(world(), { git, pins: { home: '/p' } });

    expect(paths(index)).toEqual(['a.txt']);
    expect(skip(index, 'denied')).toBeGreaterThanOrEqual(1);
  });
});

describe('a folder on another device (a mount) is not entered, by the held descriptor’s own device', () => {
  test('the plain walk leaves a mounted folder out and counts it', async () => {
    const world = disk({ same: dir(), 'same/a.txt': file(), mnt: dir(2n), 'mnt/b.txt': file() });

    const index = await build(world);

    expect(paths(index)).toEqual(['same/a.txt']);
    expect(skip(index, 'excluded')).toBe(1);
  });

  test('a Git list does not name files below a folder that is on another device', async () => {
    const world = disk({ same: dir(), 'same/a.ts': file(), mnt: dir(2n), 'mnt/b.ts': file(), 'top.ts': file() });
    const git: ProjectIndexDeps['git'] = {
      isInsideWorkTree: async () => true,
      listFiles: async () => ({ paths: ['same/a.ts', 'mnt/b.ts', 'top.ts'], truncated: false }),
    };

    const index = await build(world, { git });

    expect(paths(index)).toEqual(['top.ts', 'same/a.ts']);
    expect(skip(index, 'excluded')).toBeGreaterThanOrEqual(1);
  });
});

describe('a descendant folder is judged by the shared folder policy', () => {
  test('the plain walk does not list a folder the policy calls private, and counts it denied', async () => {
    const world = disk({ vault: dir(), 'vault/notes.txt': file(), open: dir(), 'open/a.txt': file() });
    const descendant: FolderPins['descendant'] = async real => (real === '/p/vault' ? 'private' : undefined);

    const index = await build(world, { pins: { descendant } });

    expect(paths(index)).toEqual(['open/a.txt']);
    expect(skip(index, 'denied')).toBeGreaterThanOrEqual(1);
  });

  test('a Git list drops the files of a private folder AND of every folder below it', async () => {
    const world = disk({
      vault: dir(),
      'vault/deep': dir(),
      'vault/deep/x.ts': file(),
      'vault/y.ts': file(),
      'ok.ts': file(),
    });
    const git: ProjectIndexDeps['git'] = {
      isInsideWorkTree: async () => true,
      listFiles: async () => ({ paths: ['vault/deep/x.ts', 'vault/y.ts', 'ok.ts'], truncated: false }),
    };
    const descendant: FolderPins['descendant'] = async real => (real === '/p/vault' ? 'private' : undefined);

    const index = await build(world, { git, pins: { descendant } });

    expect(paths(index)).toEqual(['ok.ts']);
    expect(skip(index, 'denied')).toBe(2);
  });

  test('a folder the policy cannot prove (not private, not readable) is left out and the answer is partial', async () => {
    const world = disk({ odd: dir(), 'odd/a.txt': file() });
    const descendant: FolderPins['descendant'] = async () => 'unreadable';

    const index = await build(world, { pins: { descendant } });

    expect(paths(index)).toEqual([]);
    expect(index.summary.coverage).toBe('partial');
  });
});

describe('a partially screened folder is skipped and the result is truncated (U4’s completeness-aware look)', () => {
  test('the plain walk skips a folder whose sign-in look saw only part of its names, and says it is not whole', async () => {
    const world = disk({ wide: dir(), 'wide/a.txt': file(), open: dir(), 'open/b.txt': file() });
    const descendant: FolderPins['descendant'] = async real => (real === '/p/wide' ? 'partial' : undefined);

    const index = await build(world, { pins: { descendant } });

    expect(paths(index)).toEqual(['open/b.txt']);
    expect(skip(index, 'truncated')).toBeGreaterThanOrEqual(1);
    expect(index.summary.coverage).toBe('partial');
  });

  test('a Git list drops the files below it and everything beneath, and says it is not whole', async () => {
    const world = disk({ wide: dir(), 'wide/deep': dir(), 'wide/deep/x.ts': file(), 'ok.ts': file() });
    const git: ProjectIndexDeps['git'] = {
      isInsideWorkTree: async () => true,
      listFiles: async () => ({ paths: ['wide/deep/x.ts', 'ok.ts'], truncated: false }),
    };
    const descendant: FolderPins['descendant'] = async real => (real === '/p/wide' ? 'partial' : undefined);

    const index = await build(world, { git, pins: { descendant } });

    expect(paths(index)).toEqual(['ok.ts']);
    expect(index.summary.coverage).toBe('partial');
    expect(skip(index, 'truncated')).toBeGreaterThanOrEqual(1);
  });
});

describe('whether a nested folder is a repository is asked of the held folder, never of a capped listing', () => {
  test('a linked worktree whose `.git` the capped listing did not name is named, not walked', async () => {
    const world = disk({ wt: dir(), 'wt/.git': file(), 'wt/a.txt': file(), 'wt/ignored.log': file() });
    world.capped.set('wt', ['a.txt', 'ignored.log']);

    const index = await build(world);

    expect(paths(index)).toEqual([]);
    expect(index.summary.nestedWorktrees).toEqual(['wt']);
  });

  test('a `.git` whose state cannot be established fails closed: the folder is not listed and the answer is partial', async () => {
    const world = disk({ odd: dir(), 'odd/.git': dir(), 'odd/a.txt': file() });
    world.refused.add('odd/.git');

    const index = await build(world);

    expect(paths(index)).toEqual([]);
    expect(index.summary.coverage).toBe('partial');
    expect(skip(index, 'unreadable')).toBeGreaterThanOrEqual(1);
  });
});

describe('one deadline covers the whole build, pinning included', () => {
  test('time spent holding the project folder is spent from the same budget the walk has', async () => {
    const clock = { now: 0 };
    const world = disk({ 'a.txt': file(), d: dir(), 'd/b.txt': file() });

    const index = await build(world, {
      nowMs: () => clock.now,
      pins: {
        project: async () => {
          clock.now += 20_000;
          return { ok: true, root: heldRoot(world) };
        },
      },
    });

    expect(paths(index)).toEqual([]);
    expect(index.summary.coverage).toBe('partial');
    expect(skip(index, 'truncated')).toBeGreaterThanOrEqual(1);
    // Told apart from a cap that bit: only this one can hold more when it is given longer.
    expect(index.late).toBe(true);
  });

  test('a build that ended inside its time is not called late', async () => {
    expect((await build(disk({ 'a.txt': file() }))).late).toBeUndefined();
  });
});

describe('the folders of a Git list are judged several at once', () => {
  test('a shared ancestor is looked at once, and what is under a private one is dropped whatever ended first', async () => {
    const folders = Array.from({ length: 40 }, (_, at) => `src/d${at}`);
    const files = [...folders.map(folder => `${folder}/a.ts`), 'vault/deep/b.ts'];
    const world = disk({
      src: dir(),
      vault: dir(),
      'vault/deep': dir(),
      'vault/deep/b.ts': file(),
      ...Object.fromEntries(folders.flatMap(folder => [[folder, dir()] as const, [`${folder}/a.ts`, file()] as const])),
    });
    const looked: string[] = [];
    let running = 0;
    let most = 0;
    const index = await build(world, {
      git: { isInsideWorkTree: async () => true, listFiles: async () => ({ paths: files, truncated: false }) },
      pins: {
        below: async (_root, rel) => {
          looked.push(rel);
          most = Math.max(most, ++running);
          await new Promise(done => setTimeout(done, 1));
          running -= 1;
          return rel === 'vault' ? { refusal: 'private' } : { device: '1' };
        },
      },
    });

    expect(paths(index)).toEqual(folders.map(folder => `${folder}/a.ts`).sort());
    expect(skip(index, 'denied')).toBe(1);
    expect(looked.filter(rel => rel === 'src')).toHaveLength(1);
    expect(looked).not.toContain('vault/deep');
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(16);
  });
});

describe('a Git child that runs out of the build’s time is the budget, not damage', () => {
  test('a list that timed out is counted as cut short (truncated), never as unreadable', async () => {
    const world = disk({ 'a.ts': file() });
    const git: ProjectIndexDeps['git'] = {
      isInsideWorkTree: async () => true,
      listFiles: async () => {
        throw new GitTimedOut('git ls-files');
      },
    };

    const index = await build(world, { git });

    expect(skip(index, 'truncated')).toBeGreaterThanOrEqual(1);
    expect(skip(index, 'unreadable')).toBe(0);
    expect(index.summary.coverage).toBe('partial');
  });

  test('a list that failed after the deadline passed is the deadline, whatever Git said', async () => {
    const clock = { now: 0 };
    const world = disk({ 'a.ts': file() });
    const git: ProjectIndexDeps['git'] = {
      isInsideWorkTree: async () => true,
      listFiles: async () => {
        clock.now += 60_000;
        throw new Error('git ls-files failed: killed');
      },
    };

    const index = await build(world, { git, nowMs: () => clock.now });

    expect(skip(index, 'truncated')).toBeGreaterThanOrEqual(1);
    expect(skip(index, 'unreadable')).toBe(0);
  });

  test('the same for the question "is this a repository": a timeout is truncated, not unreadable', async () => {
    const world = disk({ 'a.ts': file() });
    const git: ProjectIndexDeps['git'] = {
      isInsideWorkTree: async () => {
        throw new GitTimedOut('git rev-parse');
      },
      listFiles: async () => ({ paths: [], truncated: false }),
    };

    const index = await build(world, { git });

    expect(skip(index, 'truncated')).toBeGreaterThanOrEqual(1);
    expect(skip(index, 'unreadable')).toBe(0);
  });
});

describe('the build hands the cache slot the work its pins still have running (R3)', () => {
  test('an answer given while pin work is outstanding says so: the slot is held until that work has stopped', async () => {
    const outstanding = new Promise<void>(() => undefined);
    const held: Promise<unknown>[] = [];
    const deps = {
      pins: async () => ({
        project: async () => ({ ok: false, reason: 'spent' }),
        nested: async () => ({ ok: false, reason: 'spent' }),
        descendant: async () => 'spent',
        settled: () => outstanding,
      }),
      git: NOT_A_REPO,
      nowMs: () => 0,
      instant: () => '2026-11-22T00:00:00.000Z' as Instant,
      holdSlot: (work: Promise<unknown>) => void held.push(work),
    } as unknown as ProjectIndexDeps;

    const index = await buildProjectIndex('/p', deps);

    expect(skip(index, 'truncated')).toBe(1);
    expect(held.length).toBe(1);
    // It is the pins' own outstanding work, not a settled stand-in.
    const marker = Symbol('settled');
    expect(await Promise.race([held[0], Promise.resolve(marker)])).toBe(marker);
  });
});

describe('one candidate allowance covers the nested folders Git names and the files, together', () => {
  test('folders past the allowance are not inspected at all (no `.git` is asked of them) and the answer is partial', async () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f'];
    const world = disk({
      ...Object.fromEntries(
        names.flatMap(name => [
          [name, dir()],
          [`${name}/.git`, file()],
        ]),
      ),
    });
    const git: ProjectIndexDeps['git'] = {
      isInsideWorkTree: async () => true,
      listFiles: async () => ({ paths: names.map(name => `${name}/`), truncated: false }),
    };

    const index = await build(world, { git, limits: { ...DEFAULT_PROJECT_INDEX_LIMITS, maxCandidates: 3 } });

    // A marker is asked as a folder and then as a file, so folders are counted, not questions.
    const markers = [...new Set(world.asked.filter(path => path.endsWith('/.git')))];
    expect(markers.length).toBeLessThanOrEqual(3);
    expect(index.summary.nestedWorktrees.length).toBeLessThanOrEqual(3);
    expect(index.summary.coverage).toBe('partial');
    expect(skip(index, 'truncated')).toBeGreaterThanOrEqual(1);
  });
});

describe('the Files list never holds a private name (the ONE predicate in fence.ts)', () => {
  const NAMES = {
    '.bash_history': file(),
    '.secrets': file(),
    '.secrets.old': file(),
    '.okta_aws_login_config': file(),
    '.git-credentials': file(),
    credentials: file(),
    '.profile': file(),
    '.envrc': file(),
    'README.md': file(),
  } as const;
  const KEPT = ['.envrc', '.profile', 'README.md'];

  test('the plain walk (a home folder is not a repository) leaves private names out and counts them denied', async () => {
    const index = await build(disk({ ...NAMES }));

    expect(paths(index).sort()).toEqual(KEPT);
    expect(skip(index, 'denied')).toBe(6);
  });

  test('a Git list drops the same names, and a private name below a folder too', async () => {
    const world = disk({ ...NAMES, deep: dir(), 'deep/.zsh_history': file(), 'deep/ok.ts': file() });
    const git: ProjectIndexDeps['git'] = {
      isInsideWorkTree: async () => true,
      listFiles: async () => ({ paths: [...Object.keys(NAMES), 'deep/.zsh_history', 'deep/ok.ts'], truncated: false }),
    };

    const index = await build(world, { git });

    expect(paths(index).sort()).toEqual([...KEPT, 'deep/ok.ts'].sort());
    expect(skip(index, 'denied')).toBe(7);
  });
});

describe('the repositories a walk finds are indexed a few at a time', () => {
  const names = Array.from({ length: 9 }, (_, at) => `r${at}`);
  const world = () =>
    disk(
      Object.fromEntries(
        names.flatMap(name => [
          [name, dir()] as const,
          [`${name}/.git`, dir()] as const,
          ...['a.ts', 'b.ts', 'c.ts'].map(leaf => [`${name}/${leaf}`, file()] as const),
        ]),
      ),
    );
  const run = async (limits?: ProjectIndexDeps['limits'], list?: () => Promise<void>) => {
    const held = world();
    const log = { running: 0, most: 0, rootClosed: 0, runningAtClose: -1 };
    const index = build(held, {
      ...(limits === undefined ? {} : { limits }),
      pins: {
        project: async () => ({
          ok: true,
          root: {
            ...heldRoot(held),
            close: async () => {
              log.rootClosed += 1;
              log.runningAtClose = log.running;
            },
          },
        }),
        // Each repository is held as a root of its own: its files are named below it.
        nested: async path => ({
          ok: true,
          root: heldRoot(disk({ 'a.ts': file(), 'b.ts': file(), 'c.ts': file() }), path),
        }),
      },
      git: {
        isInsideWorkTree: async () => false,
        listFiles: async () => {
          log.most = Math.max(log.most, ++log.running);
          await new Promise(done => setTimeout(done, 2));
          log.running -= 1;
          await list?.();
          return { paths: ['a.ts', 'b.ts', 'c.ts'], truncated: false };
        },
      },
    });
    return { index, log };
  };

  test('four together at the most, every one whole, and the project folder is let go only after the last', async () => {
    const { index, log } = await run();

    expect(paths(await index)).toEqual(names.flatMap(name => ['a.ts', 'b.ts', 'c.ts'].map(leaf => `${name}/${leaf}`)));
    expect(log).toEqual({ running: 0, most: 4, rootClosed: 1, runningAtClose: 0 });
  });

  test('the one allowance of names holds across those that run together', async () => {
    // Nine folders are names too; six are left for the files of nine repositories that hold three each.
    const { index } = await run({ ...DEFAULT_PROJECT_INDEX_LIMITS, maxCandidates: 15 });
    const built = await index;

    expect(built.files).toHaveLength(6);
    expect(built.summary.coverage).toBe('partial');
  });

  test('a pin that fails for one of them fails the build, after the others have stopped', async () => {
    const held = world();
    let running = 0;
    let atClose = -1;
    const failing = build(held, {
      pins: {
        project: async () => ({
          ok: true,
          root: {
            ...heldRoot(held),
            close: async () => {
              atClose = running;
            },
          },
        }),
        nested: async path => {
          if (path === '/p/r0') throw new Error('the disk is gone');
          running += 1;
          await new Promise(done => setTimeout(done, 3));
          running -= 1;
          return { ok: false, reason: 'unavailable' };
        },
      },
    });

    await expect(failing).rejects.toThrow('the disk is gone');
    expect(atClose).toBe(0);
  });
});

describe('a long list gives the daemon its turn', () => {
  const git = (count: number): ProjectIndexDeps['git'] => ({
    isInsideWorkTree: async () => true,
    listFiles: async () => ({ paths: Array.from({ length: count }, (_, at) => `f${String(at)}.ts`), truncated: false }),
  });
  const run = async (count: number) => {
    let turns = 0;
    const world = disk(Object.fromEntries(Array.from({ length: count }, (_, at) => [`f${String(at)}.ts`, file()])));
    const breathe = async (): Promise<void> => {
      turns += 1;
    };
    const index = await build(world, { git: git(count), breathe });
    return { index, turns };
  };

  test('more than one slice of names is judged, sorted and counted with turns between; the list is whole and in order', async () => {
    const { index, turns } = await run(2_500);

    expect(paths(index)).toEqual([...paths(index)].sort());
    expect(index.files).toHaveLength(2_500);
    expect(turns).toBeGreaterThanOrEqual(6);
  });

  test('a short list takes no turn', async () => {
    expect((await run(10)).turns).toBe(0);
  });
});

describe('a file is not looked at a second time when its folder has been', () => {
  /** The looks of the real pins: what is in the folder, by name, when all of it was seen. */
  const seen = (world: Disk): Partial<FolderPins> => ({
    below: async (_root, rel) => {
      const node = world.nodes.get(rel);
      if (node?.type !== 'dir') return { refusal: 'unreadable' };
      const device = String(node.dev ?? 1n);
      if (world.capped.has(rel)) return { device };
      const inside = [...world.nodes.entries()].filter(([path]) => path !== '' && parentOf(path) === rel);
      return {
        device,
        entries: new Map(inside.map(([path, child]) => [path.slice(rel.length + 1), child.type])),
      };
    },
  });
  const git = (paths: readonly string[]): ProjectIndexDeps['git'] => ({
    isInsideWorkTree: async () => true,
    listFiles: async () => ({ paths, truncated: false }),
  });

  test('only what the looks did not settle is asked of the disk; what is no plain file there now is left out', async () => {
    const world = disk({
      'top.ts': file(),
      src: dir(),
      'src/a.ts': file(),
      'src/deep': dir(),
      'src/deep/b.ts': file(),
      'src/was-a-file': dir(),
      wide: dir(),
      'wide/c.ts': file(),
    });
    world.capped.set('wide', []);
    const asked: string[] = [];
    const root = heldRoot(world);
    const probe: HeldRoot['probe'] = () => {
      const inner = root.probe();
      return {
        classify: async (rels, budget) => {
          asked.push(...rels);
          return await inner.classify(rels, budget);
        },
        close: () => inner.close(),
      };
    };
    const tracked = ['top.ts', 'src/a.ts', 'src/gone.ts', 'src/was-a-file', 'src/deep/b.ts', 'wide/c.ts', 'gone/d.ts'];

    const index = await build(world, {
      git: git(tracked),
      pins: { ...seen(world), project: async () => ({ ok: true, root: { ...root, probe } }) },
    });

    expect(paths(index)).toEqual(['top.ts', 'src/a.ts', 'wide/c.ts', 'src/deep/b.ts']);
    expect(skip(index, 'unsupported')).toBe(3);
    expect(asked.sort()).toEqual(['gone/d.ts', 'src/gone.ts', 'top.ts', 'wide/c.ts']);
  });

  test('a name the folder holds in another spelling than Git is asked of the disk and stays in the list', async () => {
    const stored = 'Re\u0301sume\u0301.md';
    const named = 'R\u00e9sum\u00e9.md';
    const world = disk({ docs: dir(), [`docs/${stored}`]: file(), 'docs/read.md': file() });
    // The disk takes both spellings, and both cases, for one name, as a Mac's does.
    const root = heldRoot(world);
    const onDisk = new Set([`docs/${stored}`, 'docs/read.md'].map(name => name.normalize('NFC').toLowerCase()));
    const probe: HeldRoot['probe'] = () => ({
      classify: async rels =>
        rels.map(rel => (onDisk.has(rel.normalize('NFC').toLowerCase()) ? 'file' : 'unsupported')),
      close: async () => undefined,
    });

    const index = await build(world, {
      git: git([`docs/${named}`, 'docs/READ.md', 'docs/gone.md']),
      pins: { ...seen(world), project: async () => ({ ok: true, root: { ...root, probe } }) },
    });

    expect(paths(index).sort()).toEqual(['docs/READ.md', `docs/${named}`]);
    expect(skip(index, 'unsupported')).toBe(1);
  });

  test('a folder the policy refuses keeps its own reason, and its files are not asked of the disk', async () => {
    const world = disk({ keys: dir(), 'keys/a.ts': file(), ok: dir(), 'ok/b.ts': file() });
    const looks = seen(world);

    const index = await build(world, {
      git: git(['keys/a.ts', 'ok/b.ts']),
      pins: {
        below: async (root, rel) =>
          rel === 'keys' ? { refusal: 'private' } : ((await looks.below?.(root, rel)) ?? { refusal: 'unreadable' }),
      },
    });

    expect(paths(index)).toEqual(['ok/b.ts']);
    expect(skip(index, 'denied')).toBe(1);
    expect(skip(index, 'unsupported')).toBe(0);
  });
});
