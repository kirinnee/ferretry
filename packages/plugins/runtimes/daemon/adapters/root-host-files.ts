/**
 * {@link HostFiles} over the kernel's roots: the host's files, read only, by absolute path, every read through a
 * root handle that resolves links before it checks, refuses everything inside the daemon's own home, and never follows
 * a link out (`harness-home`, `fleet`) — or through the ONE file the kernel lets Runtimes open beside a harness home
 * (`~/.claude.json`, `RootsPort.harnessFile`: no folder listing, no write).
 *
 * A path is served only when a mount names it. Anything else is refused in a sentence, never read: this is the seam
 * that replaced the raw-path reads, so it must not be a way back to them.
 */
import { isAbsolute, join, relative, sep } from 'node:path';
import type { FencedPath, RootFileHandle, RootHandle, RootLstat, RootStat, RootsPort } from '@ferretry/kernel/contract';
import type { HostEntry, HostFiles } from './ports.ts';

/** What serves one absolute path: a root and the path inside it, or the one file a `harnessFile` handle names. */
type Mounted =
  | {
      readonly kind: 'root';
      readonly root: RootHandle;
      readonly inside: string;
      /** Rejudge a followed skill's path before traversal or a byte read (also used by the per-file copy). */
      readonly check?: (inside: string) => Promise<void>;
      /** A linked skills COLLECTION may be listed, but is never itself a source of bytes or a copy. */
      readonly browseOnly?: true;
      /** A folder the root cannot reach because a folder above it is not there is ABSENT (the fleet folder starts empty). */
      readonly absentWhenFolderMissing?: true;
    }
  | { readonly kind: 'file'; readonly file: RootFileHandle };

/** These ports promise "at most `limit` bytes": a longer file is read up to the limit, and each caller judges the length itself. */
const ATMOST = { allowTruncated: true } as const;

/** Finds what serves `absolutePath`, or `undefined` when nothing the plugin holds reaches it. */
export type HostMounts = (absolutePath: string) => Mounted | undefined;

const refused = (path: string): Error =>
  new Error(`${path} is outside the folders Runtimes may read on this machine, so it was not opened`);

/** `inside` as a relative path below `base`, or `undefined` when it is not at or under it. */
function below(base: string, path: string): string | undefined {
  if (!isAbsolute(path) || !isAbsolute(base)) return undefined;
  const inside = relative(base, path);
  if (inside === '') return '';
  return inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside) ? undefined : inside;
}

const kindOf = (stat: RootStat | RootLstat): HostEntry['kind'] => (stat.kind === 'symlink' ? 'link' : stat.kind);
const entryOf = (stat: RootStat | RootLstat): HostEntry => ({ kind: kindOf(stat), size: stat.size });

/** Whether the kernel refused as "outside" (the name's parent folder is not there): its typed `refusal`, never its sentence. */
const isOutside = (error: unknown): boolean =>
  error instanceof Error && (error as Error & { readonly refusal?: unknown }).refusal === 'outside';

/** `look`'s answer, or `undefined` when it is refused only because a folder above the name is not there. */
async function orAbsent<T>(target: Mounted, look: () => Promise<T | undefined>): Promise<T | undefined> {
  if (target.kind !== 'root' || target.absentWhenFolderMissing !== true) return await look();
  try {
    return await look();
  } catch (error) {
    if (isOutside(error)) return undefined;
    throw error;
  }
}

/** What is at `at` in a root: a root's own base has no leaf to `lstat` (the kernel checked every hop to it), so it is `stat`ed. */
const lookAt = async (target: Extract<Mounted, { kind: 'root' }>, at: FencedPath) =>
  target.inside === '' ? await target.root.stat(at) : await target.root.lstat(at);

export function rootHostFiles(mounts: HostMounts): HostFiles {
  const resolveIn = (root: RootHandle, inside: string, shown: string) => {
    const spelled = inside === '' ? '.' : inside;
    const resolved = root.resolve(spelled);
    if (!resolved.ok) throw new Error(`${shown} could not be opened (${resolved.error})`);
    return resolved.value;
  };
  const mount = (path: string): Mounted => {
    const found = mounts(path);
    if (found === undefined) throw refused(path);
    return found;
  };
  return {
    readText: async path => {
      const target = mount(path);
      if (target.kind === 'file')
        return await target.file.stat().then(s => (s === undefined ? undefined : target.file.readText()));
      if (target.browseOnly) throw refused(path);
      await target.check?.(target.inside);
      const at = resolveIn(target.root, target.inside, path);
      return await orAbsent(target, async () =>
        (await target.root.lstat(at)) === undefined ? undefined : await target.root.readText(at),
      );
    },
    readBytes: async (path, limit) => {
      const target = mount(path);
      if (target.kind === 'file')
        return await target.file.stat().then(s => (s === undefined ? undefined : target.file.readBytes(limit, ATMOST)));
      if (target.browseOnly) throw refused(path);
      await target.check?.(target.inside);
      const at = resolveIn(target.root, target.inside, path);
      return await orAbsent(target, async () =>
        (await target.root.lstat(at)) === undefined ? undefined : await target.root.readBytes(at, limit, ATMOST),
      );
    },
    stat: async path => {
      const target = mount(path);
      if (target.kind === 'root') await target.check?.(target.inside);
      const found =
        target.kind === 'file'
          ? await target.file.stat()
          : await orAbsent(target, async () => await target.root.stat(resolveIn(target.root, target.inside, path)));
      return found === undefined ? undefined : entryOf(found);
    },
    lstat: async path => {
      const target = mount(path);
      const found =
        target.kind === 'file'
          ? await target.file.lstat()
          : // The root's own base has no leaf of its own to look at: the kernel checked every hop to it (a link anywhere on
            // the way is refused), so what is there is what `stat` says.
            await orAbsent(target, async () =>
              target.inside === ''
                ? await target.root.stat(resolveIn(target.root, target.inside, path))
                : await target.root.lstat(resolveIn(target.root, target.inside, path)),
            );
      // A link leaf is metadata only: setup names and skips it without resolving its target. The kernel still checks
      // the parent walk; traversal and every byte read retain the followed skill's canonical-path guard.
      if (target.kind === 'root' && found?.kind !== 'symlink') await target.check?.(target.inside);
      return found === undefined ? undefined : entryOf(found);
    },
    list: async path => {
      const target = mount(path);
      if (target.kind === 'file') throw new Error(`${path} is one file; its folder is not listable`);
      await target.check?.(target.inside);
      const at = resolveIn(target.root, target.inside, path);
      return await orAbsent(target, async () =>
        (await lookAt(target, at)) === undefined ? undefined : await target.root.list(at),
      );
    },
    entries: async path => {
      const target = mount(path);
      if (target.kind === 'file') throw new Error(`${path} is one file; its folder is not listable`);
      await target.check?.(target.inside);
      const at = resolveIn(target.root, target.inside, path);
      return await orAbsent(target, async () => {
        if ((await lookAt(target, at)) === undefined) return undefined;
        const entries = await target.root.entries(at);
        for (const entry of entries) {
          if (entry.kind !== 'symlink') await target.check?.(join(target.inside, entry.name));
        }
        return entries.map(entry => ({
          name: entry.name,
          ...entryOf(entry),
          modified: String(entry.modified),
        }));
      });
    },
  };
}

/**
 * The mounts for the first-run scan: each harness home as a `harness-home` root scoped to that ABSOLUTE folder, and
 * `besideFile` (`~/.claude.json`) as the one declared file beside a home. Nothing else is served.
 */
export function harnessMounts(
  roots: Pick<RootsPort, 'root' | 'harnessFile'>,
  homes: readonly string[],
  besideFile?: string,
): HostMounts {
  const held = new Map<string, RootHandle>();
  return absolutePath => {
    if (besideFile !== undefined && absolutePath === besideFile)
      return { kind: 'file', file: roots.harnessFile(besideFile) };
    for (const home of homes) {
      const inside = below(home, absolutePath);
      if (inside === undefined) continue;
      let root = held.get(home);
      if (root === undefined) {
        root = roots.root('harness-home', { subfolder: home });
        held.set(home, root);
      }
      return { kind: 'root', root, inside };
    }
    return undefined;
  };
}

/**
 * The mounts for the fleet folder: its absolute path (`fleetDirectory`) and the `fleet` root that holds it. The
 * `assets/` tree is served through a root SCOPED to it, so a component folder there that is a link out (into the
 * credentials Ferretry keeps, or another runtime's home) is refused at its hop and never read into a bundle (S43).
 */
export function fleetMounts(roots: Pick<RootsPort, 'root'>, root: RootHandle, fleetDirectory: string): HostMounts {
  const assetsBase = join(fleetDirectory, 'assets');
  const assets = roots.root('fleet', { subfolder: 'assets' });
  return absolutePath => {
    const inAssets = below(assetsBase, absolutePath);
    if (inAssets !== undefined) return { kind: 'root', root: assets, inside: inAssets, absentWhenFolderMissing: true };
    const inside = below(fleetDirectory, absolutePath);
    return inside === undefined ? undefined : { kind: 'root', root, inside, absentWhenFolderMissing: true };
  };
}
