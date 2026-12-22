/**
 * Shared by the `imports-descriptor*.test.ts` files (R-0198): the real-disk world, the swap that lands after step k of ONE
 * call, and what each verb answered. It holds no test; the cases are split by host so each file stays under the 30 s line.
 *
 * "The swap" is a test double on the host's disk seam: it counts every disk step of one call (the host's own calls and
 * the `openChild` steps of every folder it hands out) and, in turn, replaces one folder by a link to a folder outside
 * the project right AFTER step k, for every k (before the first step included). Wherever it lands, the outside text,
 * the outside names and the outside size are never answered.
 */
import { expect } from 'bun:test';
import {
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import type { RootHandle } from '../../../contract/ports.ts';
import { type HostFs, type OpenedDirectory, nodeFs } from '../../../host/adapters/node-fs.ts';
import { type BracketOps, type DescriptorBracket } from '../../../host/adapters/pinned/descriptor-bracket.ts';
import { type DescriptorCalls, isSingleName } from '../../../host/adapters/pinned/descriptor-calls.ts';
import { RootError, rootsPortFor } from '../../../host/roots.ts';

const parents: string[] = [];
/** Registered by each test file with `afterEach(cleanUp)`: removes every folder `world` made. */
export const cleanUp = (): void => {
  for (const parent of parents.splice(0)) rmSync(parent, { recursive: true, force: true });
};

export const INSIDE = 'INSIDE-FIXTURE-TEXT';
export const OUTSIDE = 'OUTSIDE-FIXTURE-TEXT-WITH-A-LONGER-BODY';
const NO_PROC = '/nonexistent-descriptor-folder';

/** The five calls over `/proc/self/fd`, which Linux resolves from the held descriptor itself (as the other host tests do). */
const standIn = (): DescriptorCalls => {
  const through = (fd: number, name: string): string => {
    if (!isSingleName(name)) throw Object.assign(new Error('EINVAL: name'), { code: 'EINVAL' });
    return `/proc/self/fd/${String(fd)}/${name}`;
  };
  return {
    openat: (fd, name, flags, mode) => openSync(through(fd, name), flags, mode),
    renameat: (from, fromName, to, toName) => renameSync(through(from, fromName), through(to, toName)),
    linkat: (from, fromName, to, toName) => linkSync(through(from, fromName), through(to, toName)),
    unlinkat: (fd, name) => unlinkSync(through(fd, name)),
    mkdirat: (fd, name, mode) => mkdirSync(through(fd, name), { mode }),
  };
};

/** The working-directory bracket's one step a listing needs, spelled over `/proc/self/fd` (the real one is `fchdir`). */
const bracketStandIn = (): DescriptorBracket => {
  const here = (fd: number, name: string): string => `/proc/self/fd/${String(fd)}/${name}`;
  return {
    run: (fd: number, _folder: unknown, act: (ops: BracketOps) => unknown) =>
      act({
        here: () => lstatSync(here(fd, '.'), { bigint: true }),
        lstat: name => {
          try {
            return lstatSync(here(fd, name), { bigint: true });
          } catch (error) {
            const code = (error as { code?: string }).code;
            if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
            throw error;
          }
        },
        list: () => readdirSync(here(fd, '.')).sort(),
        rmdir: name => {
          rmdirSync(here(fd, name));
        },
      }),
  } as unknown as DescriptorBracket;
};

export const disks = {
  linux: (): HostFs => nodeFs(() => crypto.randomUUID()),
  macOS: (): HostFs =>
    nodeFs(() => crypto.randomUUID(), {
      descriptorFolder: NO_PROC,
      descriptorCalls: standIn,
      bracket: bracketStandIn,
    }),
  /** The C calls loaded but not the working-directory bracket (a listing then goes by path once the folder is proven). */
  macOSNoBracket: (): HostFs =>
    nodeFs(() => crypto.randomUUID(), { descriptorFolder: NO_PROC, descriptorCalls: standIn }),
  noReach: (): HostFs =>
    nodeFs(() => crypto.randomUUID(), {
      descriptorFolder: NO_PROC,
      descriptorCalls: () => {
        throw new Error('the C library could not be loaded');
      },
    }),
};

/** The project `proj` with `a/b/c/f.txt` inside it, and a hostile tree of the same shape outside it for each folder. */
// Synchronous disk calls: a sweep builds this world dozens of times, and the thread-pool hop of each async call is most of its cost.
export async function world(disk: HostFs = disks.linux()) {
  const parent = realpathSync(mkdtempSync(`${tmpdir()}/fy-imports-descriptor-`));
  parents.push(parent);
  const home = `${parent}/home`;
  const proj = `${parent}/ws/proj`;
  const scoped = `${proj}/a/b/c`;
  mkdirSync(`${home}/state`, { recursive: true, mode: 0o700 });
  mkdirSync(scoped, { recursive: true });
  writeFileSync(`${scoped}/f.txt`, INSIDE);
  const hostile = {
    a: `${parent}/out-a`,
    b: `${parent}/out-b`,
    c: `${parent}/out-c`,
  };
  for (const folder of [`${hostile.a}/b/c`, `${hostile.b}/c`, hostile.c]) {
    mkdirSync(folder, { recursive: true });
    writeFileSync(`${folder}/f.txt`, OUTSIDE);
    writeFileSync(`${folder}/OUTSIDE.txt`, OUTSIDE);
  }
  const rootFor = (
    fs: HostFs = disk,
    scope: { subfolder: string; within?: string } = { subfolder: scoped, within: proj },
  ) =>
    rootsPortFor(fs, { home, plugin: 'skills', worktrees: `${home}-worktrees` }, ['imports'], () => undefined).root(
      'imports',
      scope,
    );
  const folders = { a: `${proj}/a`, b: `${proj}/a/b`, c: scoped } as const;
  /** Moves the folder aside and puts a link to the hostile tree where it was. */
  const swap = (which: keyof typeof folders, hostileTree?: string): void => {
    renameSync(folders[which], `${folders[which]}-moved`);
    symlinkSync(hostileTree ?? hostile[which], folders[which]);
  };
  return { parent, home, proj, scoped, hostile, folders, rootFor, swap };
}

export const at = (root: RootHandle, path: string) => {
  const resolved = root.resolve(path);
  if (!resolved.ok) throw new Error(resolved.error);
  return resolved.value;
};

export type Verb = 'readText' | 'readBytes' | 'readTail' | 'readDurable' | 'stat' | 'list' | 'entries';
export const VERBS: readonly Verb[] = ['readText', 'readBytes', 'readTail', 'readDurable', 'stat', 'list', 'entries'];

export type Seen =
  | { readonly kind: 'answer'; readonly leak: boolean; readonly inside: boolean }
  | { readonly kind: 'refused'; readonly refusal: string };

/** One call of `verb` on the scoped folder (`f.txt`, or the folder itself): what it answered, or the refusal it gave. */
export async function observe(root: RootHandle, scoped: string, verb: Verb): Promise<Seen> {
  const text = new TextDecoder();
  try {
    switch (verb) {
      case 'readText': {
        const got = await root.readText(at(root, `${scoped}/f.txt`), 1000);
        return { kind: 'answer', leak: got.includes('OUTSIDE'), inside: got === INSIDE };
      }
      case 'readBytes': {
        const got = text.decode(await root.readBytes(at(root, `${scoped}/f.txt`), 1000));
        return { kind: 'answer', leak: got.includes('OUTSIDE'), inside: got === INSIDE };
      }
      case 'readTail': {
        const got = text.decode((await root.readTail(at(root, `${scoped}/f.txt`), 1000)).bytes);
        return { kind: 'answer', leak: got.includes('OUTSIDE'), inside: got === INSIDE };
      }
      case 'readDurable': {
        const got = await root.readDurable(at(root, `${scoped}/f.txt`), 1000);
        const body = got === undefined ? '' : text.decode(got.bytes);
        return { kind: 'answer', leak: body.includes('OUTSIDE'), inside: body === INSIDE };
      }
      case 'stat': {
        const got = await root.stat(at(root, `${scoped}/f.txt`));
        return { kind: 'answer', leak: got?.size === OUTSIDE.length, inside: got?.size === INSIDE.length };
      }
      case 'list': {
        const got = await root.list(at(root, scoped));
        return { kind: 'answer', leak: got.includes('OUTSIDE.txt'), inside: got.join() === 'f.txt' };
      }
      case 'entries': {
        const got = (await root.entries(at(root, scoped))).map(entry => entry.name);
        return { kind: 'answer', leak: got.includes('OUTSIDE.txt'), inside: got.join() === 'f.txt' };
      }
    }
  } catch (error) {
    if (error instanceof RootError) return { kind: 'refused', refusal: error.refusal };
    throw error;
  }
}

/**
 * The host's disk with every step counted: the host's own calls (after they return) and the `openChild` of every folder
 * it opens (after it returns). `after` runs ONCE right after the step numbered `swapAfter`.
 */
function counting(inner: HostFs, swapAfter: number | undefined, swap: () => void, counter: { steps: number }): HostFs {
  const step = (): void => {
    counter.steps += 1;
    if (counter.steps === swapAfter) swap();
  };
  const watched = (folder: OpenedDirectory): OpenedDirectory => ({
    ...folder,
    openChild: async (leaf, make) => {
      const child = await folder.openChild(leaf, make);
      step();
      return { ...child, folder: watched(child.folder) };
    },
  });
  return Object.fromEntries(
    Object.entries(inner).map(([name, run]) => [
      name,
      async (...args: never[]): Promise<unknown> => {
        const result = await (run as (...args: never[]) => unknown)(...args);
        step();
        return name === 'openDirectory' ? watched(result as OpenedDirectory) : result;
      },
    ]),
  ) as unknown as HostFs;
}

/** Every outcome of `verb` with the swap landing after each step in turn (and before the first). */
export async function sweep(
  host: keyof typeof disks,
  verb: Verb,
  which: 'a' | 'b' | 'c',
  /** `sameTree`: the link goes to the folder's OWN moved tree (same inodes, same text). `anchored: false`: no `within`. */
  { sameTree = false, anchored = true }: { readonly sameTree?: boolean; readonly anchored?: boolean } = {},
): Promise<{ readonly dry: Seen; readonly seen: readonly Seen[] }> {
  const run = async (swapAfter: number | undefined): Promise<{ seen: Seen; steps: number }> => {
    const w = await world(disks[host]());
    const counter = { steps: 0 };
    const swap = (): void => w.swap(which, sameTree ? `${w.folders[which]}-moved` : undefined);
    const racing = counting(disks[host](), swapAfter, swap, counter);
    if (swapAfter === 0) swap();
    const scope = anchored ? undefined : { subfolder: w.scoped };
    const seen = await observe(w.rootFor(racing, scope), w.scoped, verb);
    return { seen, steps: counter.steps };
  };
  const dry = await run(undefined);
  const seen: Seen[] = [];
  for (let after = 0; after <= dry.steps + 1; after += 1) seen.push((await run(after)).seen);
  return { dry: dry.seen, seen };
}

/** What a swap may leave: the inside answer (it landed after the folder was held) or a content-free refusal. */
export function expectNothingOutside(dry: Seen, seen: readonly Seen[]): void {
  expect(dry).toMatchObject({ kind: 'answer', leak: false, inside: true });
  expect(seen.filter(one => one.kind === 'answer' && one.leak)).toEqual([]);
  for (const one of seen) {
    if (one.kind === 'answer') expect(one.inside).toBe(true);
    else expect(['link_escape', 'changed']).toContain(one.refusal);
  }
  // The swap did land mid-call somewhere and was refused, not merely missed.
  expect(seen.some(one => one.kind === 'refused' && one.refusal === 'link_escape')).toBe(true);
}
