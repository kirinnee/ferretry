import { join } from 'node:path';
import type { StateHomeFence } from '../lib/state-home-fence.ts';
import {
  copyTreeIntoFolder,
  type FileIdentity,
  type FolderDisk,
  type GuardedFolder,
  type GuardDisk,
  type GuardLinkOptions,
  type GuardRule,
  judgeOutsideStateHomes,
  openOutsideStateHomes,
  resolveImmutableRoots,
  resolveStateHomes,
  StateHomeUnresolvedError,
  type StateHomes,
} from '../lib/state-home-guard.ts';
import { NodeGuardDisk } from './node-guard-disk.ts';

/**
 * A fleet component's source, through the one state-home guard (`../lib/state-home-guard.ts`): nothing the
 * provisioner copies or links into a runtime — the model's context — is inside the daemon's state home, judged
 * as named, at every link hop (a runtime's `auth.json` is a link IN the home that lands outside it, on the host
 * login), by real path and by identity, and every file is read through the descriptor that was checked.
 *
 * A HARD LINK IS REFUSED, WITH ONE EXCEPTION. A file with two names is the same inode under both, so nothing
 * tells whether its other name is inside the state home — and a hard link to `api-token` left in some folder is
 * exactly how a source would carry it out. The Nix store is the exception: it hard-links identical files
 * (`auto-optimise-store`), so a source linked out of it routinely has several names, and the store is
 * root-owned and immutable, so none of them can be a name in the state home — which the guard PROVES
 * (`resolveImmutableRoots`: a root-owned chain nobody this process is can write) rather than assumes. A store
 * that fails the proof (a single-user Nix install, owned by its user) gets no exception: every hard link is
 * refused there.
 */

/** Where a source may be a hard link: the Nix store, root-owned and immutable. */
export const HARD_LINK_ROOTS: readonly string[] = ['/nix/store'];

/** The most one source may bring — per file, in all, and in entries (files and folders): a runtime, not a disk. */
const MAX_SOURCE_FILE_BYTES = 256 * 1024 * 1024;
const MAX_SOURCE_TOTAL_BYTES = 1024 * 1024 * 1024;
const MAX_SOURCE_ENTRIES = 100_000;

/** The provisioner's fence: the state homes, the asset tree open inside them, and where a hard link may be. */
export interface SourceFence extends StateHomeFence {
  /** Defaults to {@link HARD_LINK_ROOTS}. A root is used only once proven immutable, so naming one grants nothing. */
  readonly hardLinkRoots?: readonly string[];
  /** The home's key files and folders, judged by identity wherever they are met (`resolveStateHomes`). */
  readonly pinned?: readonly string[];
  /** Credential trees: pin every entry without following symbolic links. */
  readonly pinnedTrees?: readonly string[];
  /** Remote disclosure only: retain credential identities across rotations and moves until shutdown. */
  readonly rememberPins?: boolean;
  /** A home not made yet is fenced by name instead of failing closed (`resolveStateHomes`). */
  readonly homesMayBeUnmade?: boolean;
}

/** One fence belongs to one daemon; rotations add identities, and path misses never remove them. */
const rememberedPins = new WeakMap<SourceFence, Map<string, StateHomes['pinned'][number]>>();

/** The fence as the disk has it now. */
export interface ResolvedSourceFence {
  readonly homes: StateHomes;
  readonly links: GuardLinkOptions;
  readonly disk: GuardDisk & FolderDisk;
}

/** A source the guard refused: the message names the rule and the home, never what the source holds. */
export class FencedSourceError extends Error {
  constructor(
    source: string,
    readonly rule: GuardRule,
    home?: string,
  ) {
    super(`refusing to provision from ${source}: ${FencedSourceError.why(rule, home)}`);
    this.name = 'FencedSourceError';
  }

  private static why(rule: GuardRule, home: string | undefined): string {
    switch (rule) {
      case 'state-home':
        return `it is inside this daemon's state home (${home ?? 'FY_HOME'}), which holds this machine's credentials, so no component may copy or link it into a runtime`;
      case 'hard-link':
        return "it is a hard link, and another of its names could be inside this daemon's state home — copy it and name the copy";
      case 'changed':
        return 'it changed while it was being checked';
      case 'not-found':
        return 'it does not exist';
      case 'loop':
        return 'it links back into itself';
      case 'too-many':
        return 'it holds too many files and folders, or too many bytes';
      default:
        return `the state-home guard refused it (${rule})`;
    }
  }
}

type Pin = StateHomes['pinned'][number];

/** One folder of a pinned tree as it was last listed: its stamp, and each entry's identity then. */
interface ListedFolder {
  readonly stamp: string;
  /** When these entries were really read (ms); a reuse keeps it, so no listing outlives {@link LISTING_LIFE_MS}. */
  readonly listedAt: number;
  readonly entries: readonly { readonly name: string; readonly identity: FileIdentity }[];
}

/**
 * How long a folder must have stood unchanged before its listing is reused. A folder's timestamps move in clock
 * ticks, so a name added in the same tick as the listing could leave them as they were; past this, any change
 * stamps a later time.
 */
const SETTLED_NS = 2_000_000_000n;

/**
 * How long a listing is reused before it is read again in full. A mount that came and went WHILE a listing was read
 * (the mount table equal before and after) could leave a wrong identity in it; this bounds how long such a miss
 * lasts. Making that mount at all needs mount rights in this daemon's own namespace.
 */
const LISTING_LIFE_MS = 60_000;

/**
 * Each fence's folder listings from its last resolve, under the mount table they were taken with: rebuilt every
 * resolve, so a folder that went is dropped, and never reused once a mount changed (a mount over one FILE moves
 * what its name reaches without touching its folder's stamp).
 */
const listedFolders = new WeakMap<
  SourceFence,
  { readonly mounts: string; readonly folders: Map<string, ListedFolder> }
>();

/**
 * A folder's stamp — what changes whenever a name in it is added, removed or renamed (its identity, size and
 * timestamps) — or `undefined` when its listing must not be reused: the disk reports no timestamps, or the folder
 * changed too recently (or in the future) to be sure no later change shares its stamp.
 */
function stampOf(folder: FileIdentity, now: bigint): string | undefined {
  if (folder.modified === undefined || folder.changed === undefined) return undefined;
  if (now - folder.modified < SETTLED_NS || now - folder.changed < SETTLED_NS) return undefined;
  return `${folder.device}:${folder.inode}:${folder.size}:${folder.links}:${folder.modified}:${folder.changed}`;
}

/**
 * Pins every entry below a credential tree's root (never following a symbolic link), by device+inode and real
 * place. A folder whose stamp is what it was at the last resolve holds the same names, and a name cannot point at
 * another inode without its folder's stamp moving, so its entries are taken from that listing instead of being
 * stat'ed again: each resolve stats the tree's FOLDERS, not its every file. A codex credential's plugin cache alone
 * is thousands of files, and a fleet read resolves the fence once per component.
 */
async function walkPinnedTree(
  root: string,
  disk: GuardDisk & FolderDisk,
  previous: ReadonlyMap<string, ListedFolder> | undefined,
  listed: Map<string, ListedFolder>,
  pins: Pin[],
  now: () => number,
): Promise<void> {
  // Synchronous where the disk allows: thousands of awaited stats are a thread-pool hop and a loop wakeup each.
  const statOf = async (path: string): Promise<FileIdentity | undefined> =>
    disk.identitySync === undefined ? await disk.identity(path) : disk.identitySync(path);
  const top = await statOf(root);
  if (top?.kind !== 'directory') return;
  // Nothing below the root is a link the walk follows, so each entry's real place is the root's real path below.
  const real = await disk.realpath(root).catch(() => {
    throw new StateHomeUnresolvedError();
  });
  const folder = async (path: string, place: string, identity: FileIdentity): Promise<void> => {
    const nowMs = now();
    const stamp = stampOf(identity, BigInt(nowMs) * 1_000_000n);
    const known = previous?.get(path);
    const reused =
      stamp !== undefined &&
      known?.stamp === stamp &&
      nowMs - known.listedAt < LISTING_LIFE_MS &&
      nowMs >= known.listedAt;
    let entries: ListedFolder['entries'];
    if (reused) entries = known.entries;
    else {
      const fresh: { name: string; identity: FileIdentity }[] = [];
      for (const name of await disk.list(path)) {
        const entry = await statOf(join(path, name));
        if (entry !== undefined) fresh.push({ name, identity: entry });
      }
      entries = fresh;
    }
    if (stamp !== undefined)
      listed.set(path, { stamp, listedAt: reused && known !== undefined ? known.listedAt : nowMs, entries });
    for (const { name, identity: listedAs } of entries) {
      const child = join(path, name);
      // A folder is stat'ed now even from a reused listing: its own names may have changed since.
      const entry = reused && listedAs.kind === 'directory' ? await statOf(child) : listedAs;
      if (entry === undefined) continue;
      pins.push({ device: entry.device, inode: entry.inode, place: join(place, name) });
      if (entry.kind === 'directory') await folder(child, join(place, name), entry);
    }
  };
  await folder(root, real, top);
}

/**
 * Resolves the configured fence. A home that cannot be resolved throws (the apply is refused, fail closed), and so
 * does an asset tree that is, or holds, a home; an asset tree that does not exist yet holds no source, so it is no
 * opening.
 */
export async function resolveSourceFence(
  fence: SourceFence,
  disk: GuardDisk & FolderDisk = new NodeGuardDisk(),
  /** The wall clock, in milliseconds: when a folder last changed and how old a listing is. */
  now: () => number = Date.now,
): Promise<ResolvedSourceFence> {
  let pins = fence.rememberPins === true ? rememberedPins.get(fence) : undefined;
  if (pins === undefined) {
    pins = new Map();
    if (fence.rememberPins === true) rememberedPins.set(fence, pins);
  }
  // Each tree's root is pinned as any other pinned path; everything below it is identified by the walk.
  const pinned = [...(fence.pinned ?? []), ...(fence.pinnedTrees ?? [])];
  // Listings are reused only under the mount table they were taken with; a disk that cannot say walks in full.
  const mounts = disk.mounts?.();
  const stored = listedFolders.get(fence);
  const walk = async (previous: ReadonlyMap<string, ListedFolder> | undefined) => {
    const listed = new Map<string, ListedFolder>();
    const found: Pin[] = [];
    for (const tree of fence.pinnedTrees ?? []) await walkPinnedTree(tree, disk, previous, listed, found, now);
    return { listed, found };
  };
  let { listed, found: identified } = await walk(
    mounts !== undefined && stored?.mounts === mounts ? stored.folders : undefined,
  );
  // A mount that landed during the walk may have hidden behind a reused listing: walk again, in full.
  const after = disk.mounts?.();
  if (after !== mounts) ({ listed, found: identified } = await walk(undefined));
  if (after === undefined) listedFolders.delete(fence);
  else listedFolders.set(fence, { mounts: after, folders: listed });
  const openings: string[] = [];
  for (const directory of fence.open) {
    if ((await disk.realpath(directory).catch(() => undefined)) !== undefined) openings.push(directory);
  }
  // A store that cannot be proven immutable (absent, or writable by this user) is no exception at all.
  const immutable = await resolveImmutableRoots(fence.hardLinkRoots ?? HARD_LINK_ROOTS, disk).catch(() => undefined);
  const homes = await resolveStateHomes(
    {
      homes: fence.homes,
      openings,
      pinned,
      identified,
      ...(fence.homesMayBeUnmade === true ? { homesMayBeUnmade: true } : {}),
    },
    disk,
  );
  for (const pin of homes.pinned) pins.set(`${pin.device}:${pin.inode}`, pin);
  return {
    homes: { ...homes, pinned: [...pins.values()] },
    links: { hops: 'every', hardLinks: immutable === undefined ? 'refuse' : { allowUnder: immutable } },
    disk,
  };
}

/**
 * Whether `source` — a file or a folder — may be provisioned, and its real path. Throws
 * {@link FencedSourceError} when the guard refuses it. A folder is judged without opening it (its contents are
 * judged one by one when it is copied); a file is opened too, so the hard-link rule and the swap check apply to
 * what a link to it will reach.
 */
export async function assertSourceUnfenced(resolved: ResolvedSourceFence, source: string): Promise<string> {
  const judged = await judgeOutsideStateHomes(source, resolved.homes, resolved.disk, resolved.links);
  if (!judged.ok) throw new FencedSourceError(source, judged.rule, judged.home);
  if (judged.value.identity.kind === 'directory') return judged.value.real;
  const opened = await openOutsideStateHomes(source, resolved.homes, resolved.disk, resolved.links);
  if (!opened.ok) throw new FencedSourceError(source, opened.rule, opened.home);
  await opened.value.close();
  return opened.value.path;
}

/**
 * The text of one component document, read through the guard: `undefined` when it is absent, not a file, over
 * `maxBytes` or unreadable, and {@link FencedSourceError} when the guard holds it inside the state home.
 */
export async function readFencedSource(
  resolved: ResolvedSourceFence,
  source: string,
  maxBytes: number,
): Promise<string | undefined> {
  const opened = await openOutsideStateHomes(source, resolved.homes, resolved.disk, resolved.links);
  if (!opened.ok) {
    if (opened.rule === 'state-home' || opened.rule === 'hard-link')
      throw new FencedSourceError(source, opened.rule, opened.home);
    return undefined;
  }
  try {
    return await opened.value.readText(maxBytes);
  } catch {
    return undefined;
  } finally {
    await opened.value.close();
  }
}

/**
 * Copies `source` — a file, or a folder and everything in it, every link followed — into the new entry
 * `leaf` of a checked destination folder, refusing the whole copy when any hop or file is inside the state
 * home. Every entry is made through the folder (its descriptor where the platform gives one) rather than
 * through whatever a path names by then. What a refusal leaves at `leaf` is the caller's to discard (the
 * provisioner stages the copy beside its destination for exactly that).
 */
export async function copyFencedSourceInto(
  resolved: ResolvedSourceFence,
  source: string,
  folder: GuardedFolder,
  leaf: string,
): Promise<void> {
  const copied = await copyTreeIntoFolder(source, folder, leaf, resolved.homes, resolved.disk, {
    ...resolved.links,
    maxFileBytes: MAX_SOURCE_FILE_BYTES,
    maxTotalBytes: MAX_SOURCE_TOTAL_BYTES,
    maxFiles: MAX_SOURCE_ENTRIES,
  });
  if (!copied.ok) throw new FencedSourceError(source, copied.rule, copied.home);
}
