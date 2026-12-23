import { basename, dirname, isAbsolute, join, normalize, relative, sep } from 'node:path';
import { BEFORE_SUFFIX, insideFence, internalRootFolder } from '../contract/home.ts';
import { ApiError } from '../contract/http.ts';
import type { FileIdentity, HostFs } from './adapters/node-fs.ts';
import {
  identityKey,
  newerThanSnapshot,
  type IndexInput,
  type PrivateIndex,
  type PrivateSnapshot,
  privateIndexOf,
  recheckIntervalOf,
  type TruncationWatcher,
} from './fence-index.ts';
import { IDENTITY_FILE } from './identity.ts';
import { HOME_FOLDERS, unpinnableDevicesOf } from './fence-overlay.ts';
import { departedFailureSentence, departedStore, type PrivateRecoveryLog } from './fence-departed.ts';
import { INTERNAL_ROOT_FOLDERS } from '../contract/internal-roots.ts';

/**
 * The fence's own guard (§7.7, §9.3, S40–S49), copied from today's state-home guard
 * (`packages/fleet/src/lib/state-home-guard.ts`) and narrowed to what the kernel's roots ask: a path is judged
 * NORMALIZED, as named, once resolved, and by IDENTITY — every folder above its real path is compared by device and
 * inode with the home and every `-before-` folder, which catches a bind mount or alias a path string would miss.
 * What is opened is then proven to be what was checked (same real path, same device and inode), so a link or a file
 * swapped in between reaches nothing. Every doubt fails closed.
 */

/** Today's `absolute`: an absolute path, normalized — `.` and `..` segments and doubled slashes are gone. */
export function absolute(path: string, what: string): string {
  if (!isAbsolute(path)) throw new TypeError(`${what} must be an absolute path: ${path}`);
  return normalize(path).replace(/(.)\/+$/, '$1');
}

/** Today's `within`: `path` is `directory` or below it ('..' only as a whole first segment). */
export const within = (directory: string, path: string): boolean => {
  const from = relative(directory, path);
  return from === '' || (from !== '..' && !from.startsWith(`..${sep}`) && !isAbsolute(from));
};

export const same = (a: { readonly device: bigint; readonly inode: bigint }, b: FileIdentity | undefined): boolean =>
  b !== undefined && a.device === b.device && a.inode === b.inode;

/** A set of identity keys that is only ever asked "is this one in it?": what the guards need, however it is held. */
interface KeyLookup {
  readonly has: (key: string) => boolean;
  readonly size: number;
}

/** The fence by name (as configured and as resolved) and by identity. */
export interface Fence {
  readonly holds?: (identity: Pick<FileIdentity, 'device' | 'inode' | 'birthNs'>) => boolean;
  readonly named: string;
  readonly real: string;
  /**
   * The real paths of the home's `state` and `config` folders that are there: today's homes are
   * `[home, state, config]`, each by its real path, so a folder linked out of the home is fenced by name wherever it
   * lives.
   */
  readonly places: readonly string[];
  /** Every identity the fence holds. Read on demand: building it costs as many entries as there are places. */
  readonly identities: readonly { readonly device: bigint; readonly inode: bigint }[];
  /** {@link identities} as comparable keys, for a lookup that does not grow with how many places are held. */
  readonly keys: KeyLookup;
  /**
   * The devices of the private trees whose members were not all indexed: an entry on one of them cannot be proven
   * not to be an alias of an unindexed member, so it is refused ({@link fencedReal}).
   */
  readonly closed: ReadonlySet<bigint>;
  /**
   * The devices whose FOLDERS an overlay renumbers (`fence-overlay.ts`), so no pin of a folder there names it. Unlike
   * {@link closed} (the leaf only) every folder of a walk at or below the root's base is judged by it ({@link fencedReal}).
   */
  readonly unpinnable?: ReadonlySet<bigint>;
}

/**
 * The home's key files and folders, relative to the home: today's `stateHomeFence(home).pinned`
 * (`packages/fleet/src/lib/state-home-fence.ts`) with the daemon's identity key at the place the kernel keeps it
 * ({@link IDENTITY_FILE}, the one owner of that path: nothing here spells it). Each is recognised by IDENTITY wherever a walk meets it, so
 * one bind-mounted or hard-linked alone into a work folder is refused under any name. The list is kept whole: its
 * v4 places (`fleet`, `fleet/homes`, `state/sessions`) still pin a home that holds them and cost nothing where absent;
 * where 5.0 keeps those folders is {@link internalRootPins}.
 */
export const PINNED_KEY_PATHS: readonly string[] = [
  'api-token',
  'api-warden-token',
  'tmux.sock',
  ...['secrets.key', 'secrets.json', 'mcp-oauth-secrets.json', 'login-secrets.json', 'passkeys.json'].map(
    name => `state/${name}`,
  ),
  IDENTITY_FILE,
  'fleet',
  'fleet/homes',
  'state/sessions',
];

/**
 * The 5.0 home's private folders, pinned like the key paths: every internal root the kernel makes for a plugin
 * (`state/<plugin>/<root>`, {@link internalRootFolder}: Ferrets' `state/ferrets/sessions` holds each ferret's
 * `environment.json` and turns, a harness's `agent-homes` its sign-in), for every plugin folder `state` holds. It is
 * today's `state/sessions` and `fleet/homes` pin at the place 5.0 keeps them, derived from the kernel's own layout so
 * the pin and the base the kernel serves can never name two places. A `-before-` folder is fenced whole already.
 */
export function internalRootPins(stateEntries: readonly string[]): readonly string[] {
  return stateEntries
    .filter(plugin => !BEFORE_SUFFIX.test(plugin))
    .flatMap(plugin => INTERNAL_ROOT_FOLDERS.map(root => internalRootFolder(plugin, root)));
}

/**
 * The kept index of the places the plugins declared private ({@link privateIndexOf}): the identity of each declared
 * place and, for a folder, of what it holds to a bounded depth (`credentials/<id>/auth.json`, a browser profile's
 * cookies, a ferret's `environment.json`), so a member bind mounted or linked out under another name is held as well.
 * One index per disk, home, declared list and look interval, shared by every root of every plugin.
 */
const INDEXES = new WeakMap<HostFs, Map<string, PrivateIndex>>();

const DEPARTED = new WeakMap<HostFs, Map<string, ReturnType<typeof departedStore>>>();
/** Who logs that a start finished a save a crash had cut off. */
const RECOVERY_LOG = new WeakMap<HostFs, PrivateRecoveryLog>();
/** A start names its log before the first look of this disk, and lets the saves a stop had ended ({@link settlePrivateSaves}) begin again. */
export function openPrivateSaves(fs: HostFs, tell: PrivateRecoveryLog): void {
  RECOVERY_LOG.set(fs, tell);
  STOPPED.delete(fs);
  for (const store of DEPARTED.get(fs)?.values() ?? []) store.reopen();
}
/** The disks whose daemon is stopping: a look that first asks for its store now gets one that saves nothing. */
const STOPPED = new WeakSet<HostFs>();
function departedOf(fs: HostFs, real: string): ReturnType<typeof departedStore> {
  const homes = DEPARTED.get(fs) ?? new Map();
  DEPARTED.set(fs, homes);
  let store = homes.get(real);
  if (store === undefined) {
    store = departedStore(fs, real, (sentence, limited) => RECOVERY_LOG.get(fs)?.(sentence, limited), !STOPPED.has(fs));
    homes.set(real, store);
  }
  return store;
}

/** Drain looks before stores: an in-flight look may not have queued its save yet. Called after host producers stop; no save begins after it. */
export async function settlePrivateSaves(fs: HostFs): Promise<void> {
  STOPPED.add(fs);
  await Promise.all([...(INDEXES.get(fs)?.values() ?? [])].map(index => index.forget()));
  await Promise.all([...(DEPARTED.get(fs)?.values() ?? [])].map(store => store.settle()));
}

/** The kernel removed the proven object. A path that merely disappeared cannot call this. */
export async function forgetPrivateRemoved(fs: HostFs, home: string, identity: FileIdentity): Promise<void> {
  const real = await fs.realpath(absolute(home, 'the home'));
  await departedOf(fs, real).forget(identity);
  await Promise.all([...(INDEXES.get(fs)?.values() ?? [])].map(async index => await index.forget()));
}

function indexOf(
  fs: HostFs,
  real: string,
  privateFiles: readonly string[],
  recheckMs: number,
  watcher?: TruncationWatcher,
): PrivateIndex {
  const kept = INDEXES.get(fs) ?? new Map<string, PrivateIndex>();
  INDEXES.set(fs, kept);
  const key = JSON.stringify([real, privateFiles, recheckIntervalOf(recheckMs)]);
  const found = kept.get(key);
  const index =
    found ??
    privateIndexOf(
      fs,
      real,
      {
        pins: stateEntries => [...PINNED_KEY_PATHS, ...internalRootPins(stateEntries)],
        private: privateFiles,
      } satisfies IndexInput,
      { recheckMs, departed: departedOf(fs, real), unpinnable: () => unpinnableDevicesOf(fs, real) },
    );
  if (found === undefined) kept.set(key, index);
  // Whoever asks may watch: the host hands every root the one watcher, so a truncation is told once, to it.
  if (watcher !== undefined) index.watch(watcher);
  return index;
}

/**
 * Whether `path` (segments below `state/`) is, holds, or is held by one of the composed private places: the same `*`
 * grammar the index reads (one whole segment). The segments are compared as far as both go, so the place itself, a
 * file inside a private folder, the folder a `*` member lives in and the plugin's own folder above a place all match.
 */
export function touchesPrivate(privateFiles: readonly string[], relativeToState: string): boolean {
  const path = ['state', ...relativeToState.split('/').filter(segment => segment !== '')];
  return privateFiles.some(place => {
    const segments = place.split('/');
    for (let at = 0; at < Math.min(segments.length, path.length); at += 1) {
      const wanted = segments[at];
      if (wanted !== '*' && wanted !== path[at]) return false;
    }
    return true;
  });
}

/** What the host is told of the looks a create makes: a failed one (to say it once) and a good one (to say it again). */
export interface PinReport {
  readonly failed: (refusal: ApiError) => void;
  readonly looked: () => void;
}

/** A history failure names its fixed ledger, never filesystem error text or file contents. */
export function reportPrivateFailure(report: PinReport | undefined, error: unknown): void {
  const sentence = departedFailureSentence(error);
  if (sentence !== undefined) report?.failed(new ApiError(503, sentence, 'private_unpinned'));
}

/**
 * The one look: resolves the home, asks `at` (given the home's real path) for the path below `state/`, and, when a
 * private place touches it, looks at the index again. The home's resolving is inside the same try as the look, so a home
 * that vanished answers the sentence below and never a system error that quotes its path.
 */
async function lookAgain(
  fs: HostFs,
  home: string,
  privateFiles: readonly string[],
  recheckMs: number,
  watcher: TruncationWatcher | undefined,
  report: PinReport | undefined,
  plugin: string,
  at: (real: string) => string | undefined,
): Promise<void> {
  let named = plugin;
  try {
    const real = await fs.realpath(absolute(home, 'the home'));
    const relativeToState = at(real);
    if (relativeToState === undefined || !touchesPrivate(privateFiles, relativeToState)) return;
    named = relativeToState.split('/')[0] ?? plugin;
    await indexOf(fs, real, privateFiles, recheckMs, watcher).renew();
    report?.looked();
  } catch (error) {
    // A pin that failed before the index was asked to look (the home did not resolve) leaves the look interval running:
    // the snapshot kept from before the create would answer until it ends. The index is found by the home's REAL path,
    // which is what could not be had, so every index of this disk forgets its interval: the next root call looks again
    // and refuses while it cannot. (A look that failed already forgot its own; this is then a no-op.)
    await Promise.all([...(INDEXES.get(fs)?.values() ?? [])].map(async index => await index.forget()));
    const refusal = new ApiError(503, unpinnedSentence(named, error), 'private_unpinned');
    report?.failed(refusal);
    throw refusal;
  }
}

/**
 * A private place was just CREATED (or replaced) at `relativeToState` (`<plugin>/<path>` below the home's `state`): looks
 * at the index again before the create is reported done, so a first write has no window in which the new file is not
 * yet pinned by identity and a root would let an alias of it through. A path no place touches costs nothing. The index
 * is the very one every root of the host reads (same disk, home, list and look interval), so the next root call
 * holds the file. A root call already running alongside the write is not covered; calls made after it returns are. A
 * look that fails rejects `ApiError(503, …, 'private_unpinned')`: the file is on disk, but no root opens anything until
 * a look succeeds, because every later answer looks again and throws too.
 */
export async function pinCreated(
  fs: HostFs,
  home: string,
  privateFiles: readonly string[],
  relativeToState: string,
  recheckMs = 0,
  watcher?: TruncationWatcher,
  report?: PinReport,
): Promise<void> {
  if (!touchesPrivate(privateFiles, relativeToState)) return;
  const plugin = relativeToState.split('/')[0] ?? '';
  await lookAgain(fs, home, privateFiles, recheckMs, watcher, report, plugin, () => relativeToState);
}

/**
 * {@link pinCreated} for a root's writer, which knows the absolute `full` path it made and not the path below `state/`:
 * the home is resolved in the same try as the look, and a path outside the home's `state` (or `state` itself) is not a
 * private place. `plugin` is named when the home itself cannot be resolved. The order differs from {@link pinCreated}:
 * the home is resolved FIRST (its real path is what says which path below `state` was made), and only then is the path
 * judged lexically, so a home that cannot be resolved refuses the create whether or not its path was private, while a
 * path no place touches costs that one resolve and no look. A failed resolve forgets the look interval (see
 * {@link lookAgain}): the next root call looks again, as it does after a failed look.
 */
export async function pinCreatedAt(
  fs: HostFs,
  home: string,
  privateFiles: readonly string[],
  full: string,
  plugin: string,
  recheckMs = 0,
  watcher?: TruncationWatcher,
  report?: PinReport,
): Promise<void> {
  await lookAgain(fs, home, privateFiles, recheckMs, watcher, report, plugin, real => {
    const state = join(real, 'state');
    return !within(state, full) || full === state ? undefined : relative(state, full);
  });
}

/** The sentence for a look that could not be made: the errno code at most, never the message (it carries a path). */
function unpinnedSentence(plugin: string, error: unknown): string {
  const code = (error as { readonly code?: unknown } | null)?.code;
  const sentence = departedFailureSentence(error);
  if (sentence !== undefined) return sentence;
  const reason = typeof code === 'string' && /^E[A-Z0-9]{1,15}$/u.test(code) ? code : 'the disk could not be read';
  return `A private file of ${plugin} could not be pinned, so no folder is opened until it can be: ${reason}.`;
}

/** What a snapshot's places are as lookups, made once per snapshot: every owner's fence and every guard reads them. */
interface SnapshotKeys {
  readonly keys: ReadonlySet<string>;
  readonly closed: ReadonlySet<bigint>;
  readonly unpinnable: ReadonlySet<bigint>;
  readonly holds: (identity: Pick<FileIdentity, 'device' | 'inode' | 'birthNs'>) => boolean;
}
const SNAPSHOT_KEYS = new WeakMap<PrivateSnapshot, SnapshotKeys>();

function keysOf(snapshot: PrivateSnapshot): SnapshotKeys {
  const kept = SNAPSHOT_KEYS.get(snapshot);
  if (kept !== undefined) return kept;
  const births = new Map<string, bigint[]>();
  for (const place of [...snapshot.places, ...(snapshot.departed?.values() ?? [])]) {
    const values = births.get(place.key) ?? [];
    values.push(place.birthNs ?? 0n);
    births.set(place.key, values);
  }
  const made = {
    keys: new Set(births.keys()),
    holds: (identity: Pick<FileIdentity, 'device' | 'inode' | 'birthNs'>) =>
      (births.get(identityKey(identity)) ?? []).some(
        birth => birth === 0n || !identity.birthNs || birth === identity.birthNs,
      ),
    closed: new Set([...snapshot.closed.flatMap(tree => [...tree.devices]), ...(snapshot.departedClosed ?? [])]),
    unpinnable: snapshot.unpinnable ?? new Set<bigint>(),
  };
  SNAPSHOT_KEYS.set(snapshot, made);
  return made;
}

/** A fence's absent entry: nothing there, or nothing a folder could be under. Anything else is a doubt. */
const isAbsent = (error: unknown): boolean => {
  const code = (error as { code?: string }).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
};

/**
 * The fence of `home`: its real path, the real path and identity of its `state` and `config` folders (today's homes
 * `[home, state, config]`, each resolved to where it really is, so one linked or bind-mounted out of the home is held
 * wherever it lives), and the identity of the home, of every `<home>-before-*` and `state/<id>-before-*` folder, and of
 * each pinned key file and folder ({@link PINNED_KEY_PATHS}) and each private place the plugins declared
 * (`privateFiles`, the composed list of every manifest's `privacy.private`) that is there — the entry itself, never followed, as
 * today's `resolveStateHomes` takes it. A home that cannot be resolved, a `state` or `config` that is there but cannot
 * be resolved or is not a folder, or a key path that cannot be looked at, fails closed (throws); one that is absent is
 * left out.
 */
export async function fenceOf(
  fs: HostFs,
  home: string,
  privateFiles: readonly string[] = [],
  recheckMs = 0,
  watcher?: TruncationWatcher,
): Promise<Fence> {
  const named = absolute(home, 'the home');
  const real = await fs.realpath(named);
  const folders = [real];
  const parent = dirname(named);
  const name = basename(named);
  const [siblings, stateEntries] = await Promise.all([fs.list(parent), fs.list(join(real, 'state'))]);
  for (const entry of siblings)
    if (entry.startsWith(`${name}-before-`) && BEFORE_SUFFIX.test(entry)) folders.push(join(parent, entry));
  for (const entry of stateEntries) if (BEFORE_SUFFIX.test(entry)) folders.push(join(real, 'state', entry));
  const [found, homes, snapshot] = await Promise.all([
    Promise.all(
      folders.map(async folder => {
        const identity = await fs.identity(folder);
        if (folder === real && identity?.kind !== 'directory') throw new Error('the home cannot be identified');
        return identity;
      }),
    ),
    Promise.all(
      HOME_FOLDERS.map(async folder => {
        const place = await fs.realpath(join(real, folder)).catch((error: unknown) => {
          if (isAbsent(error)) return undefined;
          throw error;
        });
        if (place === undefined) return undefined;
        const identity = await fs.identity(place);
        if (identity?.kind !== 'directory') throw new Error(`the home's ${folder} cannot be identified`);
        return { place, identity };
      }),
    ),
    indexOf(fs, real, privateFiles, recheckMs, watcher).snapshot(),
  ]);
  const identities: FileIdentity[] = found.filter((identity): identity is FileIdentity => identity !== undefined);
  const places: string[] = [];
  for (const entry of homes) {
    if (entry === undefined) continue;
    places.push(entry.place);
    identities.push(entry.identity);
  }
  const own = new Set(identities.map(identityKey));
  const indexed = keysOf(snapshot);
  return {
    named,
    real,
    places,
    // The private places can be thousands: this list is built only for a caller that asks for it, never per answer.
    get identities() {
      return [...identities, ...snapshot.places.map(place => ({ device: place.device, inode: place.inode }))];
    },
    keys: { has: key => own.has(key) || indexed.keys.has(key), size: own.size + indexed.keys.size },
    holds: identity => own.has(identityKey(identity)) || indexed.holds(identity),
    closed: indexed.closed,
    unpinnable: indexed.unpinnable,
  };
}

/**
 * Inside the fence by NAME: the configured home or its real path (`insideFence` covers every `-before-` folder), or
 * the real path of its `state` or `config` folder (today's `stateHomeByName`: each home as configured and as resolved).
 */
export function fencedByName(fence: Fence, path: string): boolean {
  const target = absolute(path, 'the path');
  return (
    insideFence(fence.named, target) ||
    insideFence(fence.real, target) ||
    fence.places.some(place => within(place, target))
  );
}

/**
 * Today's `stateHomeOf`: by name, then every folder from `real` up to `/` by device and inode. A folder that cannot be
 * read fails closed. A folder on an unpinnable device is refused at every level from `real` up to `base` (the root's
 * base; `real` itself when none is given), never above it: in a container `/` itself is the overlay.
 */
export async function fencedReal(fs: HostFs, fence: Fence, real: string, base: string = real): Promise<boolean> {
  if (fencedByName(fence, real)) return true;
  for (let current = absolute(real, 'the path'), first = true; ; current = dirname(current), first = false) {
    const entry = await fs.identity(current).catch(() => undefined);
    if (entry === undefined) return true;
    if (fence.holds?.(entry) ?? fence.keys.has(identityKey(entry))) return true;
    if (fence.unpinnable?.has(entry.device) && within(base, current)) return true;
    // A private tree that was not indexed whole fails closed: this entry cannot be proven not to be an alias of a member.
    if (first && fence.closed.has(entry.device)) return true;
    if (dirname(current) === current) return false;
  }
}

/**
 * What a root that is NOT an owner's must still refuse (§7.7): the home's private places — the key paths, every plugin's
 * declared private files and every other plugin's internal root folders — by name and by IDENTITY, so a file bind
 * mounted or hard linked into a plugin's own folder under any name is refused (the hard link is already refused by
 * link count; a bind mount keeps one link, so identity is the only thing that sees it). A place the root itself holds
 * (its base, a folder above it, or anything below it) is the root's own and is left out.
 */
export interface PrivateGuard {
  /** Lost history closes the device even at the opening itself; a collection budget may exempt its proven base. */
  readonly departedClosed?: ReadonlySet<bigint>;
  readonly holds?: (identity: Pick<FileIdentity, 'device' | 'inode' | 'birthNs'>) => boolean;
  readonly needsLook?: (identity: FileIdentity) => boolean;
  readonly keys: KeyLookup;
  /**
   * The devices of the private trees that were not indexed whole (a budget was reached) and are not the root's own: an
   * entry on one of them cannot be proven not to be an alias of an unindexed member, so it is held. An entry on
   * another device is proven not to be one (an alias keeps its source's device).
   */
  readonly closed: ReadonlySet<bigint>;
}

const GUARDS = new WeakMap<PrivateSnapshot, Map<string, PrivateGuard>>();

/**
 * Two places are nested when either holds the other, by name: the root's own folder and what lives in it. Both are
 * normalized absolute real paths (the index joins them, `absolute` normalizes the base), so a prefix test is exact and
 * does not resolve a path per place: this runs over every place the index holds.
 */
const nested = (a: string, b: string): boolean => {
  const below = (outer: string, inner: string): boolean =>
    inner === outer || inner.startsWith(outer.endsWith(sep) ? outer : `${outer}${sep}`);
  return below(a, b) || below(b, a);
};

/** A snapshot's places by path, made once per snapshot: what finds the places nested with a root without a scan. */
interface SnapshotPaths {
  /** The places, sorted by path: the places below a folder are one run of it. */
  readonly sorted: readonly { readonly path: string; readonly key: string }[];
  /** The places at each path (a folder above a root is looked up by name, one per level). */
  readonly at: ReadonlyMap<string, readonly string[]>;
  /** How many places hold each key: a key leaves a root's guard only when every place holding it is the root's own. */
  readonly count: ReadonlyMap<string, number>;
}
const SNAPSHOT_PATHS = new WeakMap<PrivateSnapshot, SnapshotPaths>();

function pathsOf(snapshot: PrivateSnapshot): SnapshotPaths {
  const kept = SNAPSHOT_PATHS.get(snapshot);
  if (kept !== undefined) return kept;
  const sorted = [...snapshot.places].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const at = new Map<string, string[]>();
  const count = new Map<string, number>();
  for (const place of snapshot.places) {
    const keys = at.get(place.path);
    if (keys === undefined) at.set(place.path, [place.key]);
    else keys.push(place.key);
    count.set(place.key, (count.get(place.key) ?? 0) + 1);
  }
  const made = { sorted, at, count };
  SNAPSHOT_PATHS.set(snapshot, made);
  return made;
}

/**
 * The keys a root at `base` takes out of its guard: those whose every place is nested with `base` ({@link nested}: the
 * base itself, a folder above it, or anything below it). A key that is also held by a place that is NOT the root's own
 * stays guarded, as it did when the guard was the set of the other places' keys. Costs one lookup per folder above the
 * base, a binary search, and the places below it, never a scan of every place.
 */
function ownKeysOf(snapshot: PrivateSnapshot, base: string): ReadonlySet<string> {
  const { sorted, at, count } = pathsOf(snapshot);
  const nestedPerKey = new Map<string, number>();
  const take = (key: string): void => {
    nestedPerKey.set(key, (nestedPerKey.get(key) ?? 0) + 1);
  };
  // The base and every folder above it.
  for (let current = base; ; current = dirname(current)) {
    for (const key of at.get(current) ?? []) take(key);
    if (dirname(current) === current) break;
  }
  // Every place below the base: a run of the sorted places that starts with `<base>/`.
  const prefix = base.endsWith(sep) ? base : `${base}${sep}`;
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((sorted[middle]?.path ?? '') < prefix) low = middle + 1;
    else high = middle;
  }
  for (let index = low; index < sorted.length; index += 1) {
    const place = sorted[index];
    if (place === undefined || !place.path.startsWith(prefix)) break;
    // The base itself and a folder above it were taken above; `/` is its own prefix and takes nothing twice.
    if (place.path !== base) take(place.key);
  }
  const own = new Set<string>();
  for (const [key, nestedCount] of nestedPerKey) if (nestedCount === count.get(key)) own.add(key);
  return own;
}

/**
 * The guard for a root whose real base is `base`: the identity of each private place that is there, except the
 * places that are the root's own. Recomputed on every ask (a file replaced by a rename has a new inode). A place that
 * cannot be looked at fails closed (throws), as the fence does.
 */
export async function privateGuardOf(
  fs: HostFs,
  home: string,
  base: string,
  privateFiles: readonly string[],
  recheckMs = 0,
  watcher?: TruncationWatcher,
): Promise<PrivateGuard> {
  const real = await fs.realpath(absolute(home, 'the home'));
  const snapshot = await indexOf(fs, real, privateFiles, recheckMs, watcher).snapshot();
  // One guard per snapshot and base: the kept snapshot is the same object until the places change.
  const bases = GUARDS.get(snapshot) ?? new Map<string, PrivateGuard>();
  GUARDS.set(snapshot, bases);
  const kept = bases.get(base);
  if (kept !== undefined) return kept;
  const indexed = keysOf(snapshot);
  // The snapshot's own set, less only the keys EVERY place of which is the root's own. Never a copy of the set: each
  // ferret's session folder is itself a place, so a copy per session root made the kept guards grow as the square of
  // the sessions (4,000 sessions held 4,000 sets of 8,000 keys each).
  const own = ownKeysOf(snapshot, base);
  const keys: KeyLookup =
    own.size === 0
      ? indexed.keys
      : {
          has: key => indexed.keys.has(key) && (!own.has(key) || snapshot.departed?.has(key) === true),
          size: indexed.keys.size - own.size,
        };
  const made = {
    keys,
    departedClosed: snapshot.departedClosed,
    holds: (identity: Pick<FileIdentity, 'device' | 'inode' | 'birthNs'>) =>
      (snapshot.departed?.has(identityKey(identity)) || !own.has(identityKey(identity))) && indexed.holds(identity),
    needsLook: (identity: FileIdentity) => newerThanSnapshot(snapshot, identity),
    closed: new Set([
      ...snapshot.closed.filter(tree => !nested(tree.path, base)).flatMap(tree => [...tree.devices]),
      ...(snapshot.departedClosed ?? []),
    ]),
  };
  bases.set(base, made);
  return made;
}

/**
 * The guard of a root built from the places as they are NOW: the index is made to look again (whatever its look interval
 * says) before the guard is read. Rebuilding preserves disappeared identities in the departed ledger; it cannot make
 * a move public. Birth time distinguishes inode reuse, with unknown birth time held closed. Throws when the home
 * cannot be looked at (the caller answers "held", as it does for every doubt).
 */
export async function privateGuardLookedAtNow(
  fs: HostFs,
  home: string,
  base: string,
  privateFiles: readonly string[],
  recheckMs = 0,
  watcher?: TruncationWatcher,
): Promise<PrivateGuard> {
  const real = await fs.realpath(absolute(home, 'the home'));
  await indexOf(fs, real, privateFiles, recheckMs, watcher).renew();
  return await privateGuardOf(fs, home, base, privateFiles, recheckMs, watcher);
}

/** A single operation's opening: each expected folder from the scoped base up to the whole state home. */
export interface Opening {
  readonly fence: Fence;
  readonly ancestors: ReadonlyMap<string, FileIdentity>;
}

/** One parallel identity walk on EVERY call. No clear folder or successful walk is remembered between calls.
 * Path-based ancestor exchange remains a gap for an unindexed leaf; opened leaf identities are checked separately.
 */
export async function privatelyHeld(
  fs: HostFs,
  guard: PrivateGuard,
  real: string,
  base: string,
  opening?: Opening,
  notice?: (reason: 'changed-folder' | 'private-folder') => void,
  removalParent = false,
): Promise<boolean> {
  // Removal alone may open the immediate parent, proven against the opening's captured ancestors.
  if (!within(base, real) && !(removalParent && real === dirname(base) && opening?.ancestors.has(real))) return true;
  const paths: string[] = [];
  for (let current = absolute(real, 'the path'); ; current = dirname(current)) {
    paths.push(current);
    if (opening === undefined ? current === base : dirname(current) === current) break;
  }
  const entries = await Promise.all(paths.map(async path => await fs.identity(path).catch(() => undefined)));
  for (let at = 0; at < paths.length; at++) {
    const path = paths[at] as string,
      entry = entries[at];
    if (entry === undefined) return true;
    if (guard.departedClosed?.has(entry.device)) return true;
    const expected = opening?.ancestors.get(path);
    if (expected !== undefined) {
      if (!same(expected, entry) || (guard.holds?.(entry) ?? guard.keys.has(identityKey(entry)))) return true;
      continue;
    }
    if (within(base, path)) {
      if (guard.holds?.(entry) ?? guard.keys.has(identityKey(entry))) {
        if (entry.kind === 'directory') notice?.('private-folder');
        return true;
      }
      if (path !== base && guard.closed.has(entry.device)) return true;
      if (path !== base && entry.kind === 'directory' && guard.needsLook?.(entry)) notice?.('changed-folder');
    } else if (
      opening !== undefined &&
      (fencedByName(opening.fence, path) ||
        (opening.fence.holds?.(entry) ?? opening.fence.keys.has(identityKey(entry))))
    )
      return true;
  }
  return false;
}

/** The most link hops one path may take, as the kernel allows. */
const MAX_HOPS = 40;

/** What one step of {@link walkPhysically} saw, kept so {@link walkUnchanged} can prove the step still holds. */
interface WalkStep {
  /** The place that was looked at (never followed). */
  readonly path: string;
  /** What was there, `undefined` for nothing. */
  readonly seen: FileIdentity | undefined;
  /** The text of the link, when it was one. */
  readonly text?: string;
}

/** Where {@link walkPhysically} ended, and whether it passed through a link that lives in the fence. */
export interface PhysicalWalk {
  /** A symbolic link that lives inside the fence was followed (or more than {@link MAX_HOPS} links were). */
  readonly hop: boolean;
  /**
   * The real place the walk reached: every link followed and every `..` taken from where the walk really was, never
   * from the text. When part of the path is not there it is the deepest folder that is (the missing tail is left off).
   */
  readonly at: string;
  /** Every segment was found: nothing was left off, so `at` is where the whole path leads. */
  readonly complete: boolean;
  /** Everything the walk looked at, in order, for {@link walkUnchanged}. */
  readonly trail: readonly WalkStep[];
}

const sameEntry = (a: FileIdentity | undefined, b: FileIdentity | undefined): boolean =>
  a === undefined || b === undefined ? a === b : a.kind === b.kind && identityKey(a) === identityKey(b);

/**
 * Today's `hopInsideHome`, walking `path` ONE SEGMENT AT A TIME as the kernel does: whether its resolution passes
 * through a symbolic link that LIVES inside the fence — a link in the home that leads back out — each link judged
 * where it is before it is followed, and where it ends. A `..` is taken from the real place the walk is at, so it is
 * NEVER erased lexically before the links before it are resolved (`link-to-home/out/../x` is not `link-to-home/x`).
 * The home's own configured name (a symlinked home) is not such a link. `path` must be absolute and is NOT normalized.
 *
 * The walk is made of separate path-based looks, so it cannot prove the disk stood still while it ran: it keeps what
 * each look saw (`trail`) and {@link walkUnchanged} asks the disk again.
 */
export async function walkPhysically(fs: HostFs, fence: Fence, path: string): Promise<PhysicalWalk> {
  if (!isAbsolute(path)) throw new TypeError(`the path must be an absolute path: ${path}`);
  const segments = (text: string): string[] => text.split(sep).filter(part => part !== '' && part !== '.');
  const pending = segments(path);
  const trail: WalkStep[] = [];
  let current: string = sep;
  for (let hops = 0; pending.length > 0; ) {
    const segment = pending.shift() as string;
    const next = segment === '..' ? dirname(current) : join(current, segment);
    const entry = await fs.identity(next);
    if (entry?.kind !== 'link') {
      trail.push({ path: next, seen: entry });
      if (entry === undefined) return { hop: false, at: current, complete: false, trail };
      current = next;
      continue;
    }
    if (next !== fence.named && (await fencedReal(fs, fence, next)))
      return { hop: true, at: next, complete: false, trail };
    hops += 1;
    if (hops > MAX_HOPS) return { hop: true, at: next, complete: false, trail };
    const target = await fs.readlink(next);
    trail.push({ path: next, seen: entry, text: target });
    pending.unshift(...segments(target));
    if (isAbsolute(target)) current = sep;
  }
  return { hop: false, at: current, complete: true, trail };
}

/**
 * Whether every look of `walk` still answers the same: each place has the same identity and each link the same text.
 * A place replaced, renamed over or re-pointed since the walk looked is not the place the walk's end was reached
 * through. Asked after the walk's end is judged, so a change during the judging shows too.
 */
export async function walkUnchanged(fs: HostFs, walk: PhysicalWalk): Promise<boolean> {
  for (const step of walk.trail) {
    const now = await fs.identity(step.path);
    if (!sameEntry(step.seen, now)) return false;
    if (step.text !== undefined && (await fs.readlink(step.path)) !== step.text) return false;
  }
  return true;
}

/** Whether `a` and `b` are the same object on the disk (a look at each, neither followed). */
export async function sameObject(fs: HostFs, a: string, b: string): Promise<boolean> {
  const [first, second] = [await fs.identity(a), await fs.identity(b)];
  return first !== undefined && second !== undefined && sameEntry(first, second);
}

/** Whether `path`'s resolution passes through a link that lives inside the fence ({@link walkPhysically}). */
export async function hopsThroughFence(fs: HostFs, fence: Fence, path: string): Promise<boolean> {
  return (await walkPhysically(fs, fence, path)).hop;
}

/** Where today's guard allows a file with more than one name, once proven immutable. */
export const HARD_LINK_ROOTS: readonly string[] = ['/nix/store'];

type ClosedFs = Pick<HostFs, 'identity' | 'writable'>;

/**
 * Today's `closedToThisProcess`: owned by root, never writable by other, writable by its group only when this process
 * is NOT in that group, and (a folder) refused a write by the kernel itself.
 */
async function closedToThisProcess(
  path: string,
  kind: 'file' | 'directory',
  groups: readonly number[],
  fs: ClosedFs,
): Promise<boolean> {
  const entry = await fs.identity(path).catch(() => undefined);
  if (entry?.kind !== kind || entry.owner !== 0 || (entry.mode & 0o002) !== 0) return false;
  if ((entry.mode & 0o020) !== 0 && groups.includes(entry.group)) return false;
  return kind === 'file' || !(await fs.writable(path).catch(() => true));
}

/**
 * Today's `resolveImmutableRoots`: each root's real path and every folder above it are folders closed to this process
 * (a multi-user Nix store). A root that fails is left out — naming one grants nothing.
 */
export async function resolveImmutableRoots(fs: HostFs, roots: readonly string[]): Promise<readonly string[]> {
  const groups = await fs.groups();
  const proven: string[] = [];
  for (const root of roots) {
    const resolved = await fs.realpath(absolute(root, 'an immutable root')).catch(() => undefined);
    if (resolved === undefined) continue;
    let closed = true;
    for (let current = resolved; ; current = dirname(current)) {
      if (!(await closedToThisProcess(current, 'directory', groups, fs))) {
        closed = false;
        break;
      }
      if (dirname(current) === current) break;
    }
    if (closed) proven.push(resolved);
  }
  return proven;
}

/**
 * Today's `hardLinkAllowed`: a file with several names at `real` may be used only under a proven immutable root, owned
 * by root itself, with every folder from its own up to that root closed to this process the way the root is.
 */
export async function hardLinkAllowed(fs: HostFs, immutable: readonly string[], real: string): Promise<boolean> {
  const root = immutable.find(candidate => within(candidate, real));
  if (root === undefined) return false;
  const groups = await fs.groups();
  if (!(await closedToThisProcess(real, 'file', groups, fs))) return false;
  for (let current = dirname(real); within(root, current); current = dirname(current)) {
    if (!(await closedToThisProcess(current, 'directory', groups, fs))) return false;
    if (current === root || dirname(current) === current) break;
  }
  return true;
}
