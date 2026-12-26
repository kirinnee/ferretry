import { err, type Instant, ok, type Result } from '@ferretry/std';
import {
  type Clock,
  type JsonlRecords,
  MAX_STATE_RANGE_BYTES,
  MAX_STATE_TAIL_BYTES,
  type SqliteHandle,
  type StateDamage,
  type StateFileDef,
  type StateAppended,
  type StateLine,
  type StatePort,
  type StateRange,
  type StateRead,
  type StateVersion,
} from '../../contract/index.ts';
import { StoreDamagedError, StoreUpgradingError, UndeclaredStateFileError } from './errors.ts';
import { damageOf, describeFault, encodeDocument, openDocument, shapeOf, stateLabel } from './format.ts';
import type { HostFileInfo, HostFs } from './host-fs.ts';
import { isInternalRootFolder } from '../../contract/internal-roots.ts';
import { assertRecordSize, scanJsonlWindow } from './jsonl-scan.ts';
import {
  inspectStateFile,
  readBytesFile,
  readJsonDocument,
  readJsonlLines,
  readJsonlRecords,
  type JsonReadMeter,
  type SlowJsonRead,
} from './readers.ts';
import { KeyedSerialExecutor } from './serial-executor.ts';
import { streamJsonlLines } from './stream-lines.ts';
import { readCheckedJsonl } from './checked-records.ts';
import { checkSqlite, nodeSqliteFiles, openSqlite, type SqliteFiles } from './sqlite-store.ts';
import { documentStepOf, type UpgradeEvent, type UpgradePacing, Upgrader, UpgradeTracker } from './upgrade.ts';

const PRIVATE_FILE_MODE = 0o600;

/** The most time one background-check slice spends upgrading JSON members before it hands the cursor back (CORE-76). */
const UPGRADE_PAGE_BUDGET_MS = 20;
const PRIVATE_DIRECTORY_MODE = 0o700;

/** A name that fills the `*` of a collection path: one path segment, no dots-only, no separators. */
const COLLECTION_NAME = /^[A-Za-z0-9_][A-Za-z0-9._%~-]{0,200}$/u;

/** Within this of now, a status-change time is not yet a stamp a later write would have to move (the fence's racy window). */
const RACY_NS = 20_000_000n;

/** {@link StateVersion.settled}: a fine-grained, device-and-ctime stamp that is old enough that no later write shares it. */
function settled(info: HostFileInfo): boolean {
  const changed = info.changedAtNs;
  if (changed === undefined || info.device === undefined) return false;
  return changed % 1_000_000n !== 0n && BigInt(Date.now()) * 1_000_000n - changed > RACY_NS;
}

/** The version stamp a read answers for the file as it stood: from one `lstat`/`fstat`, never a read. */
function versionOf(info: HostFileInfo): StateVersion {
  const stamp = info.changedAtNs === undefined ? '' : `:${String(info.device)}:${String(info.changedAtNs)}`;
  return { size: info.size, etag: `${info.inode}:${info.size}:${info.modifiedAtMs}${stamp}`, settled: settled(info) };
}

export interface StateDamageEvent {
  readonly damage: StateDamage;
  /** `narrower`: the file read as its narrower value; the subsystem stays up. The plugin audits it. */
  readonly policy: 'subsystem' | 'narrower';
  readonly at?: Instant;
}

export interface StatePortOptions {
  /** The home, absolute. The port is rooted at `<home>/state/<pluginId>/`. */
  readonly home: string;
  readonly pluginId: string;
  /** Every file the plugin declared; the port refuses any other. */
  readonly files: readonly StateFileDef[];
  readonly fs: HostFs;
  readonly clock?: Pick<Clock, 'now'>;
  /** What boot found already (`openPluginState`), so `damaged()` is right before the first read. */
  readonly initialDamage?: readonly StateDamage[];
  readonly initialNarrowed?: readonly StateDamage[];
  /** The host's live serving-state projection; called synchronously on damage and repair. */
  readonly changed?: (damage: readonly StateDamage[]) => void;
  readonly sqliteFiles?: SqliteFiles;
  /** Told each time a file is found damaged (logging, audit). */
  readonly report?: (event: StateDamageEvent) => void;
  /** Told each time reading and parsing one JSON document took over 20 ms, with the store's id (CORE-1b). */
  readonly onSlowJsonRead?: (event: SlowJsonRead) => void;
  /** The monotonic clock, in milliseconds, that times a JSON read; `performance.now` when absent. */
  readonly monotonicMs?: () => number;
  /**
   * The fence's pin on the home's private places. Absent: nothing is private here (the kernel's own state, a unit test).
   * Present: a create of a private place is pinned by identity before the create is reported done (§7.7).
   */
  readonly pin?: PrivatePin;
  /**
   * CORE-76: the one forward step of a file (`upgrade` on its def). `tracker` is shared by every port of one plugin
   * (boot builds two), so an upgrade started by the first is the second's too; `pacing` is the Pacer's turn-taking for a
   * journal's slices (absent: the loop is handed back between slices and nothing more).
   */
  readonly upgrade?: {
    readonly tracker?: UpgradeTracker;
    readonly pacing?: UpgradePacing;
    readonly told?: (event: UpgradeEvent) => void;
    readonly slice?: (tookMs: number) => void;
  };
}

/** What the state port asks of the fence about the private places; paths are `<plugin>/<path>`, below the home's `state`. */
export interface PrivatePin {
  /** Whether the path is, holds or is held by a private place (synchronous, no disk). */
  readonly holds: (relativeToState: string) => boolean;
  /** Looks at the fence index again; rejects (`private_unpinned`) when the look cannot be made. */
  readonly created: (relativeToState: string) => Promise<void>;
}

/** The contract's {@link StatePort} plus what only the host needs. */
export interface HostStatePort extends StatePort {
  /** Host-only recovery: strictly revalidate at most one single JSON file's current I/O marker. */
  revalidateIoDamage(): Promise<void>;
  /** Files that are damaged but read as their narrower value (`onDamaged: { narrower }`): never the subsystem. */
  narrowed(): readonly StateDamage[];
  /** Where a DECLARED sqlite file lives, for a worker to open itself; anything else throws. */
  sqliteGrant(def: StateFileDef, name?: string): { readonly path: string; readonly label: string };
  /**
   * One slice of the background check of every collection member boot did not look at (CORE-70): at most `limit`
   * members from `cursor` (absent: the start), each checked as boot would have and any damage noted exactly as a read
   * notes it. Answers where the next slice starts, or `next: undefined` when every member has been looked at.
   */
  checkPage(cursor: StateCheckCursor | undefined, limit: number): Promise<StateCheckPage>;
  /** How many members the background check will walk right now (one folder listing per collection). */
  countMembers(): Promise<number>;
  /**
   * CORE-76: brings every SINGLE file that has an upgrade step to this release's format, at open. A JSON document is
   * upgraded here; a journal's upgrade is started (and, with `wait`, finished: a core piece does not serve until it is).
   * Answers the files that could not be upgraded, each with the def that decides how its damage is held.
   */
  upgradeAtOpen(options: {
    readonly wait: boolean;
  }): Promise<readonly { readonly def: StateFileDef; readonly damage: StateDamage }[]>;
  /** The files being upgraded now, and how far each is (`fy doctor`, the status line). */
  upgrading(): readonly { readonly file: string; readonly percent: number }[];
}

/** Where the background check stands in one plugin: opaque to the caller, which only hands it back. */
export interface StateCheckCursor {
  /** The declared file being walked (its index in the plugin's list). */
  readonly file: number;
  /** The member names of that file, listed once when the walk reached it. */
  readonly names?: readonly string[];
  /** How many of `names` have been looked at. */
  readonly at: number;
}

export interface StateCheckPage {
  /** Absent when nothing is left to check. */
  readonly next?: StateCheckCursor;
  /** Members looked at by this slice (those a read had already verified are not counted). */
  readonly checked: number;
  /**
   * Set when the slice stopped on a journal that waits for another journal's upgrade: `next` is where to try again,
   * and the walk is NOT over. A walk that reads "same cursor" as "nothing more" would leave every later N-1 journal
   * unupgraded for the whole release (CORE-76).
   */
  readonly waiting?: true;
}

/** Whether the cursor moved on: the background job stops when a slice leaves it where it was. */
export const checkCursorAdvanced = (before: StateCheckCursor | undefined, after: StateCheckCursor): boolean =>
  before === undefined || after.file > before.file || (after.file === before.file && after.at > before.at);

interface Located {
  readonly path: string;
  readonly relative: string;
  readonly label: string;
}

/** `state/<pluginId>/` — one plugin's data, and nothing else. */
export const pluginStateRoot = (home: string, pluginId: string): string => `${home}/state/${pluginId}`;

function validatePath(def: StateFileDef): void {
  const segments = def.path.split('/');
  const wildcards = def.path.split('*').length - 1;
  if (
    def.path === '' ||
    def.path.startsWith('/') ||
    segments.some(segment => segment === '' || segment === '.' || segment === '..') ||
    wildcards > 1
  )
    throw new UndeclaredStateFileError(`state ${def.name}: "${def.path}" is not a path inside the plugin's folder`);
  // A fixed file under a folder the kernel makes for a root (`sessions/`, `credentials/`, `downloads/`,
  // `agent-homes/`) would mix state-port files into that root's base, written by the state port's rules rather than the
  // root's. Refused for every plugin, the owner of the root included. (A collection is judged name by name instead.)
  if (wildcards === 0 && isInternalRootFolder(segments[0] ?? ''))
    throw new UndeclaredStateFileError(
      `state ${def.name}: "${def.path}" sits under "${segments[0]}", a folder the kernel makes for a root`,
    );
}

/** The text of a jsonl file made of `value`, an array of records, each line encoded and bounded as an append would. */
function jsonlRecords(def: StateFileDef, value: unknown): string {
  if (!Array.isArray(value)) throw new TypeError(`state ${def.name}: a jsonl file is written from an array of records`);
  return value
    .map(record => {
      const line = encodeDocument(def, record, false);
      assertRecordSize(line);
      return `${line}\n`;
    })
    .join('');
}

export function createStatePort(options: StatePortOptions): HostStatePort {
  const { home, pluginId, fs } = options;
  const root = pluginStateRoot(home, pluginId);
  const sqliteFiles = options.sqliteFiles ?? nodeSqliteFiles;
  const serial = new KeyedSerialExecutor();
  const monotonic = options.monotonicMs ?? (() => performance.now());
  const meter: JsonReadMeter | undefined =
    options.onSlowJsonRead === undefined
      ? undefined
      : { now: options.monotonicMs ?? (() => performance.now()), slow: options.onSlowJsonRead };
  const declared = new Map<string, StateFileDef>();
  const paths = new Map<string, string>();
  for (const def of options.files) {
    validatePath(def);
    if (declared.has(def.name)) throw new UndeclaredStateFileError(`state ${def.name}: declared twice by ${pluginId}`);
    const claimed = paths.get(def.path);
    if (claimed !== undefined)
      throw new UndeclaredStateFileError(`state ${def.name}: ${def.path} is already claimed by ${claimed}`);
    declared.set(def.name, def);
    paths.set(def.path, def.name);
  }
  /**
   * Collection members whose file was looked at whole since the daemon started (CORE-70: boot looks at none): a jsonl
   * member is checked, once, before its first read; the background job marks what it has been through. A member that was
   * found damaged is never in it, so it is looked at again by the next read (a repaired file clears at once).
   */
  const verified = new Set<string>();
  /** One strict pass over a member: what it found, and whether it may clear the member's own standing structural marker. */
  const verifying = new Map<string, Promise<{ damage: StateDamage | undefined; clears: boolean }>>();
  const damaged = new Map<string, StateDamage>((options.initialDamage ?? []).map(damage => [damage.file, damage]));
  const narrowed = new Map<string, StateDamage>((options.initialNarrowed ?? []).map(damage => [damage.file, damage]));
  // Note memory is independent of write guards: successful reads reset reporting, never permission to overwrite.
  const noted = new Map([...damaged, ...narrowed]);
  const tracker = options.upgrade?.tracker ?? new UpgradeTracker();
  let revalidationAt = 0;

  /**
   * A plain name, or, for an opaque NAMED TREE (a def whose path ends `/*`, today's Conversation files under
   * `state/conversation/<ferret>/`), path-safe segments such as `F12/turns/turn-001.md`: each segment a plain
   * name, none `.` or `..`, and the tree's folder claimed by no other declared file.
   */
  const nameAllowed = (def: StateFileDef, name: string): boolean => {
    const plain = (segment: string): boolean => COLLECTION_NAME.test(segment) && segment !== '.' && segment !== '..';
    // A name that would put a file at the top of the plugin's state folder under a kernel-made root's folder name
    // (`sessions`) is refused here, as `listCollection` would hide it: write, read and list agree.
    if (isInternalRootFolder(def.path.replace('*', () => name).split('/')[0] ?? '')) return false;
    if (!name.includes('/')) return plain(name);
    if (def.store !== 'opaque' || !def.path.endsWith('/*')) return false;
    const folder = def.path.slice(0, -1);
    if ([...declared.values()].some(other => other.name !== def.name && other.path.startsWith(folder))) return false;
    return name.split('/').every(plain);
  };

  const locate = (def: StateFileDef, name: string | undefined): Located => {
    const known = declared.get(def.name);
    if (known === undefined || known.path !== def.path || known.store !== def.store || known.format !== def.format)
      throw new UndeclaredStateFileError(`${pluginId} did not declare the state file "${def.name}"`);
    const collection = def.path.includes('*');
    if (collection !== (name !== undefined))
      throw new UndeclaredStateFileError(
        collection
          ? `state ${def.name} is a collection: it needs a name`
          : `state ${def.name} is one file: it takes no name`,
      );
    if (name !== undefined && !nameAllowed(def, name))
      throw new UndeclaredStateFileError(`state ${def.name}: "${name}" is not a valid name`);
    const relative = name === undefined ? def.path : def.path.replace('*', name);
    return { path: `${root}/${relative}`, relative, label: stateLabel(pluginId, relative) };
  };

  /**
   * A damage is said ONCE per file, until a successful read or repair forgets its note, or another damage is found (a
   * different reason or sentence): a standing damage that a look finds every ten seconds is one fact, not 720 lines an hour.
   */
  const note = (def: StateFileDef, damage: StateDamage): void => {
    const policy = def.onDamaged === 'subsystem' ? 'subsystem' : 'narrower';
    const guards = policy === 'subsystem' ? damaged : narrowed;
    const guarded = guards.get(damage.file);
    // A later I/O fault cannot turn structural damage into an automatically recoverable marker.
    const next = damage.reason === 'io' && guarded !== undefined && guarded.reason !== 'io' ? guarded : damage;
    guards.set(damage.file, next);
    if (policy === 'subsystem' && (guarded?.reason !== next.reason || guarded.sentence !== next.sentence))
      options.changed?.([...damaged.values()]);
    const known = noted.get(damage.file);
    if (known?.reason === damage.reason && known.sentence === damage.sentence) return;
    noted.set(damage.file, damage);
    options.report?.({ damage, policy, ...(options.clock === undefined ? {} : { at: options.clock.now() }) });
  };
  const healthy = (label: string): void => {
    noted.delete(label);
    const repaired = damaged.delete(label);
    narrowed.delete(label);
    if (repaired) options.changed?.([...damaged.values()]);
  };

  const fileMode = (def: StateFileDef): number =>
    def.store === 'secret' ? PRIVATE_FILE_MODE : (def.mode ?? PRIVATE_FILE_MODE);

  /** CORE-76: the one forward step of a file with an `upgrade`; every other file never reaches it. */
  const upgrader = new Upgrader({
    fs,
    serial,
    tracker,
    modeOf: fileMode,
    ...(options.upgrade?.pacing === undefined ? {} : { pacing: options.upgrade.pacing }),
    ...(options.upgrade?.told === undefined ? {} : { told: options.upgrade.told }),
    ...(options.upgrade?.slice === undefined ? {} : { slice: options.upgrade.slice }),
    etagOf: async path => {
      const info = await fs.info(path);
      return info === undefined ? undefined : versionOf(info).etag;
    },
  });

  // An upgrade ends in whichever port the plugin serves: a journal's runs on in the background, after the port that started
  // it was replaced (boot builds two), so its end is announced to every port that listens, through the shared tracker.
  tracker.subscribe({ failed: (def, damage) => note(def, damage), upgraded: label => healthy(label) });
  // A failure that ended before this port existed is damage it starts with (nothing is announced twice).
  for (const { def, damage } of tracker.failed.values()) {
    if (declared.get(def.name)?.path !== def.path) continue;
    (def.onDamaged === 'subsystem' ? damaged : narrowed).set(damage.file, damage);
  }

  /**
   * The file is at this release's format when this answers `undefined`; otherwise the damage that says why it never will
   * be (already noted). A JSON document is upgraded here, inline; a journal whose upgrade is not finished THROWS
   * `StoreUpgradingError`, which did nothing and may be retried. Every call that reads or changes a file with a step
   * asks first, so a reader never sees empty, damaged or two shapes. A file with no step costs one property read.
   */
  const current = async (def: StateFileDef, at: Located): Promise<StateDamage | undefined> =>
    documentStepOf(def) === undefined ? undefined : await upgrader.ensure(def, at);

  /**
   * The check boot used to make of every collection member, made at the member's first read instead: a jsonl member is
   * streamed once through the same inspection (format and schema of every line); concurrent first readers share one
   * pass. A damage is noted exactly as boot noted it (the plugin goes `damaged`, the log and the doctor say so) and
   * answered, so the read refuses it by sentence. A JSON document, a secret and a database are checked by their own
   * read or open already, and a single file at boot, so only a jsonl member is looked at here.
   */
  const verifyMember = async (def: StateFileDef, at: Located): Promise<StateDamage | undefined> => {
    if (def.store !== 'jsonl' || !def.path.includes('*') || verified.has(at.label)) return undefined;
    let pass = verifying.get(at.label);
    if (pass === undefined) {
      const marker = damaged.get(at.label) ?? narrowed.get(at.label);
      pass = (async () => {
        const before = await fs.info(at.path);
        const damage = await inspectStateFile(fs, def, at.path, at.label, sqliteFiles);
        const after = await fs.info(at.path);
        // Only a strict pass over the SAME incarnation may clear the STRUCTURAL marker that stood when it began (an io marker has its own recovery); a lenient read never does.
        const clears =
          damage === undefined &&
          marker !== undefined &&
          marker.reason !== 'io' &&
          before?.regularFile === true &&
          after?.regularFile === true &&
          versionOf(before).etag === versionOf(after).etag &&
          (damaged.get(at.label) ?? narrowed.get(at.label)) === marker;
        return { damage, clears };
      })().finally(() => verifying.delete(at.label));
      verifying.set(at.label, pass);
    }
    const { damage, clears } = await pass;
    if (damage === undefined) {
      verified.add(at.label);
      if (clears) healthy(at.label);
      else noted.delete(at.label);
    } else note(def, damage);
    return damage;
  };

  /** Line-by-line reading (`records` / `tail`): only an io fault or a missing required file is a damage. */
  const lenient = async <Shape>(
    def: StateFileDef<string, Shape>,
    name: string | undefined,
    maxBytes: number | undefined,
  ): Promise<JsonlRecords<Shape>> => {
    const at = locate(def, name);
    if (def.store !== 'jsonl') throw new TypeError(`state ${def.name}: only a jsonl file is read line by line`);
    const found = (await current(def, at)) ?? (await verifyMember(def, at));
    if (found !== undefined) {
      if (def.onDamaged === 'subsystem') throw new StoreDamagedError(found);
      return { records: [], unreadable: 0 };
    }
    const read = await readJsonlLines(fs, def, at.path, at.label, maxBytes);
    if (!read.ok) {
      note(def, read.error);
      if (def.onDamaged === 'subsystem') throw new StoreDamagedError(read.error);
      return { records: [], unreadable: 0 };
    }
    noted.delete(at.label);
    return read.value;
  };

  /** Whether the background check walks this declared file's members: a single file was checked at boot, a cache is
   * rebuilt, and a secret or an opaque file is only looked for when it must be there. */
  const walksMembers = (def: StateFileDef): boolean =>
    def.path.includes('*') &&
    def.store !== 'sqlite-cache' &&
    ((def.store !== 'secret' && def.store !== 'opaque') || def.required === true);

  /**
   * A JSON document read. A document over its cap is refused unread (it rejects, and the caller still sees that), but it is
   * also NOTED as io damage when it is a collection member (boot no longer looks at those; a single file still is looked at at
   * boot and a refusal at a read stays only a refusal), so the doctor says so before the background job reaches it.
   */
  const readJson = async <Shape>(def: StateFileDef<string, Shape>, at: Located) => {
    try {
      return await readJsonDocument(fs, def, at.path, at.label, meter);
    } catch (error) {
      if (error instanceof RangeError && def.path.includes('*'))
        note(def, damageOf(at.label, 'io', describeFault(error)));
      throw error;
    }
  };

  /**
   * A file once found damaged is never written over: it is looked at again, and cleared only if it was repaired. A
   * collection member nobody has read yet is looked at FIRST (boot looks at none): a write or an append never goes over
   * damage it has not seen. One look per member per run; a secret or an opaque member is only a presence.
   */
  const guardWrite = async (def: StateFileDef, at: Located): Promise<void> => {
    if (!damaged.has(at.label) && !narrowed.has(at.label)) {
      if (!def.path.includes('*') || verified.has(at.label)) return;
      if (def.store === 'jsonl') {
        const found = await verifyMember(def, at);
        if (found !== undefined) throw new StoreDamagedError(found);
      } else if (def.store === 'json') {
        const first = await readJson(def, at);
        if (!first.ok) {
          note(def, first.error);
          throw new StoreDamagedError(first.error);
        }
        verified.add(at.label);
      }
      return;
    }
    const again =
      def.store === 'jsonl'
        ? await readJsonlRecords(fs, def, at.path, at.label)
        : def.store === 'json'
          ? await readJson(def, at)
          : ok(undefined);
    if (!again.ok) throw new StoreDamagedError(again.error);
    healthy(at.label);
  };

  /**
   * A private place was just made or replaced: the fence index looks again before the caller is told it is done, so the
   * first write has no window in which the new file (a new inode on every atomic replace) is not yet pinned.
   */
  const pinned = async (at: Located): Promise<void> => {
    await options.pin?.created(`${pluginId}/${at.relative}`);
  };

  const readRaw = async <Shape>(def: StateFileDef<string, Shape>, at: Located): Promise<StateRead<Shape>> => {
    if (def.store === 'json') return await readJson(def, at);
    if (def.store === 'secret' || def.store === 'opaque')
      return (await readBytesFile(fs, def, at.path, at.label)) as StateRead<Shape>;
    throw new TypeError(`state ${def.name}: a ${def.store} file is not read with read()`);
  };

  const locateTree = (def: StateFileDef, name: string): Located => {
    const at = locate(def, name);
    if (def.store !== 'opaque' || !def.path.endsWith('/*'))
      throw new TypeError('state operation needs an opaque named tree');
    return at;
  };

  /** Check every parent with lstat; a planted link never becomes a route into another folder. */
  const treeParents = async (path: string, create: boolean, checkHome = true): Promise<boolean> => {
    const parts = path
      .slice(home.length + 1)
      .split('/')
      .slice(0, -1);
    let parent = home;
    for (const part of [...(checkHome ? [''] : []), ...parts]) {
      if (part !== '') parent += `/${part}`;
      const info = await fs.info(parent);
      if (info === undefined) {
        if (!create) return false;
        await fs.ensureDirectory(parent, PRIVATE_DIRECTORY_MODE);
      } else if (!info.directory) throw new TypeError('state parent is not a directory');
    }
    return true;
  };

  const port: HostStatePort = {
    async revalidateIoDamage() {
      const candidates = options.files.filter(
        def =>
          def.store === 'json' && !def.path.includes('*') && damaged.get(locate(def, undefined).label)?.reason === 'io',
      );
      const def = candidates[revalidationAt++ % candidates.length];
      if (def === undefined) return;
      const at = locate(def, undefined);
      const marker = damaged.get(at.label);
      await serial.run(at.path, async () => {
        if (damaged.get(at.label) !== marker) return;
        try {
          const before = await fs.info(at.path);
          if (before === undefined ? def.required === true : !before.regularFile) return;
          const result = await readJson(def, at);
          if (!result.ok) {
            if (damaged.get(at.label) === marker) note(def, result.error);
            return;
          }
          const after = await fs.info(at.path);
          // The same marker AND incarnation (or optional absence) must survive the strict, bounded read.
          const sameFile =
            before === undefined
              ? after === undefined && result.value === undefined
              : after?.regularFile === true && versionOf(before).etag === versionOf(after).etag;
          if (sameFile && damaged.get(at.label) === marker) healthy(at.label);
        } catch {
          // A failed stat or an over-cap document keeps the guard; the kernel can retry later.
        }
      });
    },
    async stat(def, name) {
      const at = locateTree(def, name);
      if (!(await treeParents(at.path, false))) return undefined;
      const info = await fs.info(at.path);
      if (info === undefined) return undefined;
      const kind =
        info.symlink === true ? 'symlink' : info.directory ? 'directory' : info.regularFile ? 'file' : undefined;
      if (kind === undefined) throw new TypeError('state entry is not a file, directory or symlink');
      return { kind, modifiedMs: info.modifiedAtMs };
    },
    async entries(def, name) {
      const at = locateTree(def, name);
      if (!(await treeParents(at.path, false))) return [];
      const info = await fs.info(at.path);
      if (info === undefined || info.symlink === true || !info.directory) return [];
      return (await fs.list(at.path)).map(entry => ({
        name: entry.name,
        kind: entry.directory ? ('directory' as const) : entry.regularFile ? ('file' as const) : ('symlink' as const),
      }));
    },
    async createPrivateDirectory(def, name) {
      const at = locateTree(def, name);
      await treeParents(at.path, true);
      await fs.createPrivateDirectory(at.path);
      await pinned(at);
    },
    async removeEmptyDirectory(def, name) {
      const at = locateTree(def, name);
      if (!(await treeParents(at.path, false))) return;
      await fs.removeEmptyDirectory(at.path);
    },
    sqliteGrant(def: StateFileDef, name?: string) {
      const at = locate(def, name);
      if (def.store !== 'sqlite' && def.store !== 'sqlite-cache')
        throw new TypeError(`state ${def.name}: only a sqlite file is opened on a worker`);
      // The worker creates the file with no pin, so a private place that is a database is refused, as sqlite() does.
      if (options.pin?.holds(`${pluginId}/${at.relative}`) === true)
        throw new TypeError(
          `state ${def.name}: a database cannot be a private place, as it cannot be pinned before it opens`,
        );
      // The worker opens the file itself, so its first grant is where the member is looked at (a cheap read of its header).
      if (def.path.includes('*') && !verified.has(at.label)) {
        const damage = checkSqlite(def, at.path, at.label, sqliteFiles);
        if (damage !== undefined) {
          note(def, damage);
          throw new StoreDamagedError(damage);
        }
        verified.add(at.label);
        noted.delete(at.label);
      }
      return { path: at.path, label: at.label };
    },
    async read<Shape>(def: StateFileDef<string, Shape>, name?: string): Promise<StateRead<Shape>> {
      const at = locate(def, name);
      const stale = await current(def, at);
      if (stale !== undefined) return def.onDamaged === 'subsystem' ? err(stale) : ok(undefined);
      const result = await readRaw(def, at);
      if (result.ok) {
        noted.delete(at.label);
        return result;
      }
      note(def, result.error);
      // A narrower reading is reviewed to refuse whatever the file grants; the subsystem is not damaged.
      return def.onDamaged === 'subsystem' ? result : ok(undefined);
    },

    async write<Shape>(def: StateFileDef<string, Shape>, value: Shape, name?: string): Promise<void> {
      const at = locate(def, name);
      if (def.store === 'sqlite' || def.store === 'sqlite-cache')
        throw new TypeError(`state ${def.name}: a ${def.store} file is not written with write()`);
      // A jsonl file is replaced WHOLE from its records, atomically and on the same chain as its appends: the one way a
      // log is compacted (a rotation) without a reader ever seeing half of it.
      const records = def.store === 'jsonl' ? jsonlRecords(def, value) : undefined;
      const stale = await current(def, at);
      if (stale !== undefined) throw new StoreDamagedError(stale);
      await serial.run(at.path, async () => {
        await guardWrite(def, at);
        if (records !== undefined) await fs.writeAtomic(at.path, records, fileMode(def));
        else if (def.store === 'json')
          await fs.writeAtomic(at.path, `${encodeDocument(def, value, true)}\n`, fileMode(def));
        else {
          if (!(value instanceof Uint8Array) && typeof value !== 'string')
            throw new TypeError(`state ${def.name}: a ${def.store} file holds bytes`);
          await fs.writeAtomic(at.path, value, fileMode(def));
        }
        await pinned(at);
      });
    },

    async update<Shape>(
      def: StateFileDef<string, Shape>,
      fn: (current: Shape | undefined) => Shape | Promise<Shape>,
      name?: string,
    ): Promise<Result<Shape, StateDamage>> {
      const at = locate(def, name);
      if (def.store !== 'json') throw new TypeError(`state ${def.name}: only a json file is updated in place`);
      const stale = await current(def, at);
      if (stale !== undefined) return err(stale);
      return await serial.run(at.path, async () => {
        const current = await readJson(def, at);
        // Damaged is not empty: a read-modify-write never starts from a file it could not read.
        if (!current.ok) {
          note(def, current.error);
          return err(current.error);
        }
        healthy(at.label);
        const next = await fn(current.value);
        // Declined: the transform answered the very value it was given, so nothing is written.
        if (current.value !== undefined && next === current.value) return ok(next);
        await fs.writeAtomic(at.path, `${encodeDocument(def, next, true)}\n`, fileMode(def));
        await pinned(at);
        return ok(next);
      });
    },

    async append<Shape>(def: StateFileDef<string, Shape>, entry: Shape, name?: string): Promise<StateAppended> {
      const at = locate(def, name);
      if (def.store !== 'jsonl') throw new TypeError(`state ${def.name}: only a jsonl file is appended to`);
      const line = encodeDocument(def, entry, false);
      assertRecordSize(line);
      const stale = await current(def, at);
      if (stale !== undefined) throw new StoreDamagedError(stale);
      return await serial.run(at.path, async () => {
        await guardWrite(def, at);
        // An append keeps its file's inode: only the one that makes the file is a new place to pin.
        const made =
          options.pin?.holds(`${pluginId}/${at.relative}`) === true && (await fs.info(at.path)) === undefined;
        const placed = await fs.appendLine(at.path, line, fileMode(def));
        if (made) await pinned(at);
        return placed;
      });
    },

    async appendAll<Shape>(
      def: StateFileDef<string, Shape>,
      entries: readonly Shape[],
      name?: string,
    ): Promise<{ readonly offset: number; readonly end: number }> {
      const at = locate(def, name);
      if (def.store !== 'jsonl') throw new TypeError(`state ${def.name}: only a jsonl file is appended to`);
      const lines = entries.map(entry => {
        const line = encodeDocument(def, entry, false);
        assertRecordSize(line);
        return line;
      });
      const stale = await current(def, at);
      if (stale !== undefined) throw new StoreDamagedError(stale);
      return await serial.run(at.path, async () => {
        await guardWrite(def, at);
        const made =
          options.pin?.holds(`${pluginId}/${at.relative}`) === true && (await fs.info(at.path)) === undefined;
        const placed = await fs.appendLines(at.path, lines, fileMode(def));
        if (made) await pinned(at);
        return placed;
      });
    },

    encodedBytes<Shape>(def: StateFileDef<string, Shape>, entries: readonly Shape[]): number {
      if (def.store !== 'jsonl') throw new TypeError(`state ${def.name}: only a jsonl file is appended to`);
      return entries.reduce((sum, entry) => {
        const line = encodeDocument(def, entry, false);
        assertRecordSize(line);
        return sum + Buffer.byteLength(line, 'utf8') + 1;
      }, 0);
    },

    async makeDurable(def, name) {
      const at = locate(def, name);
      await serial.run(at.path, async () => await fs.makeDurable(at.path, `${home}/state`));
    },

    async *lines<Shape>(def: StateFileDef<string, Shape>, name?: string): AsyncIterable<Shape> {
      // Today's journal read, as a stream: the file is read a piece at a time and a record is handed out as soon as its
      // line is complete, so a journal of any size costs one piece. A bad line is skipped and the rest still read
      // (records() counts what was skipped).
      const at = locate(def, name);
      if (def.store !== 'jsonl') throw new TypeError(`state ${def.name}: only a jsonl file is read line by line`);
      const found = (await current(def, at)) ?? (await verifyMember(def, at));
      if (found !== undefined) {
        if (def.onDamaged === 'subsystem') throw new StoreDamagedError(found);
        return;
      }
      const stream = streamJsonlLines(fs, def, at.path, at.label);
      try {
        for (;;) {
          const step = await stream.next();
          if (!step.done) {
            yield step.value;
            continue;
          }
          // An io fault (or a missing required file) ends the read; records already handed out stand.
          if (!step.value.ok) {
            note(def, step.value.error);
            if (def.onDamaged === 'subsystem') throw new StoreDamagedError(step.value.error);
          } else noted.delete(at.label);
          return;
        }
      } finally {
        await stream.return({ ok: true, value: 0 });
      }
    },

    async version(def: StateFileDef, name?: string): Promise<StateVersion | undefined> {
      const at = locate(def, name);
      // Mid-upgrade the file's version changes at the rename: the answer waits for it like every other op's.
      await current(def, at);
      const info = await fs.info(at.path);
      return info === undefined ? undefined : versionOf(info);
    },

    async range<Shape>(
      def: StateFileDef<string, Shape>,
      options: { readonly offset: number; readonly length: number; readonly name?: string },
    ): Promise<StateRange<Shape> | undefined> {
      const { offset, length } = options;
      if (!Number.isSafeInteger(offset) || offset < 0)
        throw new TypeError(`state ${def.name}: a range starts at a non-negative byte`);
      if (!Number.isInteger(length) || length < 1 || length > MAX_STATE_RANGE_BYTES)
        throw new TypeError(`state ${def.name}: range reads 1 to ${MAX_STATE_RANGE_BYTES} bytes`);
      const at = locate(def, options.name);
      if (def.store !== 'jsonl') throw new TypeError(`state ${def.name}: only a jsonl file is read by range`);
      const found = (await current(def, at)) ?? (await verifyMember(def, at));
      if (found !== undefined) {
        if (def.onDamaged === 'subsystem') throw new StoreDamagedError(found);
        return undefined;
      }
      let read: Awaited<ReturnType<HostFs['readRange']>>;
      try {
        read = await fs.readRange(at.path, offset, length);
      } catch (error) {
        const damage = damageOf(at.label, 'io', describeFault(error));
        note(def, damage);
        throw new StoreDamagedError(damage);
      }
      if (read === undefined) {
        if (def.required !== true) return undefined;
        const damage = damageOf(at.label, 'missing');
        note(def, damage);
        throw new StoreDamagedError(damage);
      }
      noted.delete(at.label);
      const atEnd = offset + read.bytes.byteLength >= read.info.size;
      const window = scanJsonlWindow(read.bytes, offset, atEnd);
      let unreadable = window.problems;
      const lines: StateLine<Shape>[] = [];
      for (const record of window.records) {
        const place = `${at.label} byte ${record.byteOffset}`;
        const opened = openDocument(def, place, record.value);
        const shape = opened.ok ? shapeOf(def, place, opened.value) : opened;
        if (shape.ok) lines.push({ value: shape.value, offset: record.byteOffset, length: record.byteLength });
        else unreadable += 1;
      }
      return { lines, unreadable, next: window.next, end: atEnd, version: versionOf(read.info) };
    },

    async checkedRecords(def, options) {
      // Observational: what one caller may not read is no damage of the file's, so nothing is noted and no subsystem is ever
      // taken out of serving by asking. The caller gets the fault; an ordinary read or write still notes a real one.
      const at = locate(def, options.name);
      return await readCheckedJsonl(fs, def, at.path, at.label, options.maxBytes);
    },

    async records<Shape>(def: StateFileDef<string, Shape>, name?: string): Promise<JsonlRecords<Shape>> {
      return await lenient(def, name, undefined);
    },

    async tail<Shape>(
      def: StateFileDef<string, Shape>,
      options: { readonly maxBytes: number; readonly name?: string },
    ): Promise<JsonlRecords<Shape>> {
      const { maxBytes } = options;
      if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_STATE_TAIL_BYTES)
        throw new TypeError(`state ${def.name}: tail reads 1 to ${MAX_STATE_TAIL_BYTES} bytes`);
      return await lenient(def, options.name, maxBytes);
    },

    async list(def: StateFileDef): Promise<readonly string[]> {
      const known = declared.get(def.name);
      if (known === undefined || known.path !== def.path)
        throw new UndeclaredStateFileError(`${pluginId} did not declare the state file "${def.name}"`);
      return await listCollection(fs, root, def);
    },

    async remove(def: StateFileDef, name?: string): Promise<void> {
      const at = locate(def, name);
      // Preserve a chosen link at FY_HOME itself; refuse linked parents anywhere below it.
      if (def.store === 'opaque' && def.path.endsWith('/*') && !(await treeParents(at.path, false, false))) return;
      // A file mid-upgrade is not removed under it: the upgrade would write its new file back over the gap.
      const running = tracker.running.get(at.label);
      if (running !== undefined) throw new StoreUpgradingError(at.label, running.percent);
      await serial.run(at.path, async () => {
        await fs.remove(at.path);
        if (def.store === 'sqlite' || def.store === 'sqlite-cache') {
          await fs.remove(`${at.path}-wal`);
          await fs.remove(`${at.path}-shm`);
        }
        healthy(at.label);
      });
    },

    pathOf(def: StateFileDef, name?: string): string {
      const at = locate(def, name);
      // The mark is read from the DECLARATION, never from the def handed in: only an opt-in jsonl is named for its outside reader.
      const followed = def.store === 'jsonl' && declared.get(def.name)?.outsideReader !== undefined;
      if (def.store !== 'opaque' && !followed)
        throw new TypeError(
          `state ${def.name}: only an opaque file's path, or a followed record file's, is handed out`,
        );
      return at.path;
    },

    async pinMade(def: StateFileDef, name?: string): Promise<void> {
      const at = locate(def, name);
      if (def.store !== 'opaque')
        throw new TypeError(`state ${def.name}: only an opaque file is made outside the port`);
      await pinned(at);
    },

    sqlite(def: StateFileDef, name?: string): SqliteHandle {
      const at = locate(def, name);
      if (def.store !== 'sqlite' && def.store !== 'sqlite-cache')
        throw new TypeError(`state ${def.name}: not a sqlite file`);
      // The handle is returned at once, so the file it makes cannot be pinned before the caller has it: a private place
      // that is a database is refused rather than left in the window (no manifest declares one).
      if (options.pin?.holds(`${pluginId}/${at.relative}`) === true)
        throw new TypeError(
          `state ${def.name}: a database cannot be a private place, as it cannot be pinned before it opens`,
        );
      try {
        return openSqlite(def, at.path, at.label, sqliteFiles);
      } catch (error) {
        if (error instanceof StoreDamagedError) note(def, error.damage);
        throw error;
      }
    },

    async countMembers() {
      let total = 0;
      for (const def of options.files) if (walksMembers(def)) total += (await listCollection(fs, root, def)).length;
      return total;
    },

    async checkPage(cursor, limit) {
      let file = cursor?.file ?? 0;
      let names = cursor?.names;
      let from = cursor?.at ?? 0;
      let checked = 0;
      // CORE-76: the time one slice may spend upgrading JSON members, so a page of 64 stays one short slice.
      let upgradeMs = 0;
      let waiting = false;
      while (file < options.files.length) {
        const def = options.files[file] as StateFileDef;
        if (!walksMembers(def)) {
          file += 1;
          names = undefined;
          from = 0;
          continue;
        }
        names ??= await listCollection(fs, root, def);
        while (from < names.length && checked < limit && upgradeMs < UPGRADE_PAGE_BUDGET_MS) {
          const name = names[from] as string;
          from += 1;
          const relative = def.path.replace('*', name);
          const label = stateLabel(pluginId, relative);
          if (verified.has(label)) continue;
          checked += 1;
          if (documentStepOf(def) !== undefined) {
            // One journal at a time: another being rewritten means this one waits for the next page. It is NOT looked at
            // now (at the previous format it would read as damaged), and `from` stays on it so the next page retries it.
            if (def.store === 'jsonl' && tracker.running.size > 0 && !tracker.running.has(label)) {
              from -= 1;
              checked -= 1;
              waiting = true;
              break;
            }
            // A member at the previous format is upgraded by the sweep too, so none is left behind for the next bump to make
            // too old. A JSON document is one short slice (timed); a journal starts in the background, one at a time.
            const began = monotonic();
            let stale: StateDamage | undefined;
            try {
              stale = await upgrader.ensure(def, { path: `${root}/${relative}`, label });
            } catch (error) {
              if (!(error instanceof StoreUpgradingError)) throw error;
            }
            upgradeMs += monotonic() - began;
            // A member that could not be upgraded is damaged already (said once); a journal still being upgraded is not
            // looked at now: its first read, once it is whole, is its check.
            if (stale !== undefined || tracker.running.has(label)) continue;
          }
          const damage =
            def.store === 'jsonl'
              ? await verifyMember(def, { path: `${root}/${relative}`, relative, label })
              : await inspectStateFile(fs, def, `${root}/${relative}`, label, sqliteFiles);
          if (damage !== undefined && def.store !== 'jsonl') note(def, damage);
        }
        if (from < names.length)
          return { next: { file, names, at: from }, checked, ...(waiting ? { waiting: true as const } : {}) };
        file += 1;
        names = undefined;
        from = 0;
      }
      return { checked };
    },

    async upgradeAtOpen(opening) {
      const failed: { def: StateFileDef; damage: StateDamage }[] = [];
      for (const def of options.files) {
        if (documentStepOf(def) === undefined || def.path.includes('*')) continue;
        const at = locate(def, undefined);
        let damage: StateDamage | undefined;
        try {
          damage = await upgrader.ensure(def, at);
        } catch (error) {
          if (!(error instanceof StoreUpgradingError)) throw error;
          if (opening.wait) damage = await upgrader.settled(at.label);
        }
        if (damage !== undefined) failed.push({ def, damage });
      }
      return failed;
    },
    upgrading: () => tracker.progress(),
    damaged: () => [...damaged.values()],
    narrowed: () => [...narrowed.values()],
  };
  return port;
}

/** The names a collection path holds right now, sorted; never a scratch file of an atomic write. */
export async function listCollection(fs: HostFs, root: string, def: StateFileDef): Promise<readonly string[]> {
  const star = def.path.indexOf('*');
  if (star < 0) throw new TypeError(`state ${def.name} is one file, not a collection`);
  const before = def.path.slice(0, star);
  const after = def.path.slice(star + 1);
  const slash = before.lastIndexOf('/');
  const folder = slash < 0 ? root : `${root}/${before.slice(0, slash)}`;
  const prefix = before.slice(slash + 1);
  const nested = after.includes('/');
  const names: string[] = [];
  for (const entry of await fs.list(folder)) {
    // A root's base the kernel made inside the plugin's own state folder (`sessions/`) is not one of its names.
    if (folder === root && isInternalRootFolder(entry.name)) continue;
    if (entry.name.startsWith('.') && !prefix.startsWith('.')) continue;
    if (!entry.name.startsWith(prefix)) continue;
    if (nested) {
      if (entry.directory) names.push(entry.name.slice(prefix.length));
      continue;
    }
    if (!entry.name.endsWith(after) || entry.name.length <= prefix.length + after.length) continue;
    names.push(entry.name.slice(prefix.length, entry.name.length - after.length));
  }
  return names.filter(name => COLLECTION_NAME.test(name)).toSorted();
}
