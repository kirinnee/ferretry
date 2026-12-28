import { join, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { FileIdentity, HostFs, OpenedFile } from './adapters/node-fs.ts';
import type { IndexedPlace } from './fence-index.ts';

const WITNESS_LIMIT = 256;
const ROW_BYTES = 16 * 1024;
/** The most entries the checkpoint (and the list of closed devices) may hold. */
const CHECKPOINT_LIMIT = 262_144;
const SHARD_ROWS = 64n;
const SHARD_BYTES = Number(SHARD_ROWS) * (ROW_BYTES + 256);
const DEPARTED_FAILURE =
  'Cannot verify or preserve state/kernel/fence-departed.json; all fenced file reads, including public work/project files and private openings, are refused. For EACCES, check ownership and permissions of state/kernel and its ledger files first. Stop the daemon, restore this checkpoint from a trusted backup with its shards, then restart; see docs/grants.md.';
const DIRTY_FAILURE =
  'Unfinished save at state/kernel/fence-departed.dirty, and that file cannot be read or is damaged; all fenced file reads, including public work/project files and private openings, are refused. Restart once: a marker that can be read is finished by itself. If this stays, stop the daemon and quarantine all old served trees (including external work/project roots), then establish a clean state home. There is no automatic identity-recovery tool. Only after that recovery remove state/kernel/fence-departed.dirty and restart; see docs/grants.md. A declaration-only look cannot recover moved identities.';
const SAVE_FAILURE =
  'Cannot finish saving state/kernel/fence-departed.json; the dirty marker is set and all fenced file reads are refused. Restore storage before restarting so this process can save its retained observations. For EACCES, check ownership and permissions first. If already restarted, follow the dirty-start quarantine steps in docs/grants.md.';
const MARKER_FAILURE =
  'Cannot flush state/kernel/fence-departed.dirty; unsaved sightings are retained only in memory and fenced reads are refused. A total write fault followed by restart can lose them; restore storage before restarting. For EACCES, check ownership and permissions first. See docs/grants.md.';

/** Said in the log when a start finds a save a crash had cut off, BEFORE it is finished: the marker held every entry of it. */
const REPLAYED =
  'A save of the private-file list was cut off (a crash, a hard stop or a power loss). Every entry of it was kept in state/kernel/fence-departed.dirty and is being saved again; none is lost.';
/** The same for a marker that names no entry (an older build wrote it): what it cannot know is said, never hidden. */
const REBUILT =
  'A save of the private-file list was cut off, and the marker state/kernel/fence-departed.dirty does not name every entry it held (an older build wrote it, or an entry could not be written). The list is being rebuilt from the private files on disk now. The limit: a private file first seen in that save AND moved out of its place before this start is not known to be private; if you moved one, delete it or move it back. This note is kept in state/kernel/fence-departed.limit.txt. See docs/grants.md.';
/** On disk before a process that could not read its marker saves anything: a crash then must not look like nothing was lost. */
const UNSURE =
  'The marker state/kernel/fence-departed.dirty could not be read at a start, so what that start saw could only be kept beside it. The limit: a private file first seen then AND moved out of its place before a later start is not known to be private if that save was cut off too; if you moved one, delete it or move it back. See docs/grants.md.';
/** The marker of an older build, byte for byte: it says that a save was under way and nothing else. This build never writes it. */
const OLDER_MARKER = '{"format":1}';
/** Far above any save (about 1,500,000 entries). Past it the save is refused, and the marker already there keeps its entries. */
const MARKER_BYTES = 256 * 1024 * 1024;

/** One checkpoint row: device, inode, birth time (digits) and the path under the home (no `/` first, no `.`, `..` or empty piece). */
const rowAccepted = (row: unknown): row is readonly [string, string, string, string] => {
  if (!Array.isArray(row) || row.length !== 4) return false;
  const [device, inode, birth, path] = row as readonly unknown[];
  return (
    typeof device === 'string' &&
    typeof inode === 'string' &&
    typeof birth === 'string' &&
    typeof path === 'string' &&
    /^\d+$/u.test(device) &&
    /^\d+$/u.test(inode) &&
    /^\d+$/u.test(birth) &&
    !path.startsWith('/') &&
    !path.split('/').some(part => part === '..' || part === '.' || part === '') &&
    !path.includes('\0') &&
    Buffer.byteLength(JSON.stringify(row)) <= ROW_BYTES
  );
};

const checksum = (places: unknown, closed: unknown): string =>
  createHash('sha256').update(JSON.stringify({ places, closed })).digest('hex');

/**
 * `state/kernel/fence-departed.json`, the checkpoint: the departed history's immutable base. A field beside these four is
 * ignored; the checksum must hold over the rows and the closed devices exactly as written. The reader takes the file by this
 * schema, then turns each row into a place. The shard files and the dirty marker beside it are other forms, each guarded by
 * its own checksum in this file, and are NOT in this record. The record's hash sees the FORM only: the rules inside a refine (the digits and
 * the path of a row, the checksum) are not in it, so a change there does not turn the record red. tests/unit/host/stored-forms.test.ts holds those
 * rules against the old checks and must never go. The record is `kernel:fence-departed.json` in config/store-schemas.tsv.
 */
export const DepartedCheckpointSchema = z
  .object({
    format: z.literal(1),
    places: z
      .array(z.tuple([z.string(), z.string(), z.string(), z.string()]).refine(row => rowAccepted(row)))
      .max(CHECKPOINT_LIMIT),
    closed: z.array(z.string().regex(/^\d+$/u)).max(CHECKPOINT_LIMIT),
    checksum: z.string(),
  })
  .refine(saved => saved.checksum === checksum(saved.places, saved.closed));

const STOPPING = 'The daemon is stopping, so no private place is looked at any more.';

/** Fixed diagnostics only: never forward filesystem error text, private paths or history bytes. */
export function departedFailureSentence(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'FENCE_DIRTY') return DIRTY_FAILURE;
  if (code === 'FENCE_MARKER') return MARKER_FAILURE;
  if (code === 'FENCE_UNSAVED') return SAVE_FAILURE;
  return code === 'FENCE_DEPARTED' ? DEPARTED_FAILURE : undefined;
}
const RELEASE = new FinalizationRegistry<Map<string, OpenedFile>>(held => {
  for (const file of held.values()) void file.close().catch(() => undefined);
});

/** Told what a start found cut off; `limited` when something about it cannot be known, so no log level hides it. */
export type PrivateRecoveryLog = (sentence: string, limited: boolean) => void;

/** Exact identity history: unlink proofs compact churn; moves persist, without a device-wide overflow refusal. */
export function departedStore(fs: HostFs, home: string, tell: PrivateRecoveryLog = () => undefined, open = true) {
  const folderPath = join(home, 'state/kernel');
  const path = join(folderPath, 'fence-departed.json');
  const shards = join(folderPath, 'fence-departed');
  const dirtyPath = join(folderPath, 'fence-departed.dirty');
  // For a person, never read back: the limit of a rebuilt list, on disk before the marker that proves it goes.
  const limitPath = join(folderPath, 'fence-departed.limit.txt');
  // The old bounded file remains an immutable base. Each changed identity overrides it in one bounded shard.
  const maxBytes = 64 * 1024 * 1024;
  let known: Map<string, IndexedPlace> | undefined;
  const checkpointKeys = new Set<string>();
  const pages = new Map<string, Map<string, IndexedPlace | undefined>>();
  const corrupt = new Set<string>();
  const closed = new Set<bigint>();
  const pending = new Map<string, IndexedPlace | undefined>();
  const sideRows = new Map<string, Map<string, IndexedPlace>>();
  const sideSaved = new Map<string, string>();
  const epoch = crypto.randomUUID().replaceAll('-', '');
  /** After {@link settle}: the process is about to exit, so a look that comes now is refused before it can begin a save. */
  let stopped = !open;
  let started = false;
  let dirtyStart = false;
  let marked = false;
  /** What the marker on disk says, so a save with more entries than it names writes it again before anything else. */
  let markerText: string | undefined;
  /** The save being finished was cut off with a marker that names no entry: kept in the marker until that save is whole. */
  let unnamed = false;
  let newSightings = false;
  const witnesses = new Map<string, OpenedFile>();
  let witnessCeiling = 8;
  let witnessSized = false;
  let tail: Promise<unknown> = Promise.resolve();
  const keyOf = (id: { device: bigint; inode: bigint }): string => `${id.device}:${id.inode}`;
  const sameBirth = (a: IndexedPlace, b: { birthNs?: bigint }): boolean =>
    !a.birthNs || !b.birthNs || a.birthNs === b.birthNs;
  const shardName = (key: string): string => {
    const [device, inode] = key.split(':');
    return `${device}-${BigInt(inode as string) / SHARD_ROWS}.json`;
  };
  const rowOf = (place: IndexedPlace): readonly string[] => {
    const row = [String(place.device), String(place.inode), String(place.birthNs ?? 0n), relative(home, place.path)];
    if (Buffer.byteLength(JSON.stringify(row)) > ROW_BYTES) throw new Error();
    return row;
  };
  const writable = (place: IndexedPlace): boolean => {
    try {
      return rowOf(place).length > 0;
    } catch {
      return false;
    }
  };
  const shardChecksum = (places: unknown, removed: unknown): string =>
    createHash('sha256').update(JSON.stringify({ places, removed })).digest('hex');
  const shardText = (page: ReadonlyMap<string, IndexedPlace | undefined>): string => {
    const places = [...page.values()].filter((p): p is IndexedPlace => p !== undefined).map(rowOf);
    const removed = [...page].filter(([, p]) => p === undefined).map(([key]) => key.split(':')[1]);
    const text = JSON.stringify({ places, removed, checksum: shardChecksum(places, removed) });
    if (page.size > Number(SHARD_ROWS) || Buffer.byteLength(text) > SHARD_BYTES) throw new Error();
    return text;
  };
  const checkpoint = (places: readonly IndexedPlace[]): string => {
    const rows = places.map(rowOf),
      closed: string[] = [];
    return JSON.stringify({ format: 1, places: rows, closed, checksum: checksum(rows, closed) });
  };
  const placeOf = (row: unknown): IndexedPlace => {
    if (!rowAccepted(row)) throw new Error();
    const device = BigInt(row[0]),
      inode = BigInt(row[1]),
      birthNs = BigInt(row[2]);
    return { key: keyOf({ device, inode }), device, inode, birthNs, path: join(home, row[3]) };
  };
  /**
   * The marker names every entry the save under way must not lose, so a start after a crash can finish that save itself.
   * It is written whole (temp file, flush, rename) before anything it covers, and read back only when its checksum holds.
   */
  const markerOf = (changes: ReadonlyMap<string, IndexedPlace | undefined>): string => {
    const rows: (readonly string[])[] = [];
    let some = unnamed;
    for (const place of changes.values()) {
      if (place === undefined) continue;
      if (writable(place)) rows.push(rowOf(place));
      else some = true; // The save itself refuses this entry; the marker keeps every other one and says that one is missing.
    }
    const text = JSON.stringify({ unnamed: some, places: rows, checksum: checksum(rows, some) });
    if (Buffer.byteLength(text) > MARKER_BYTES) throw new Error();
    return text;
  };
  /** The entries of a marker found at start, and whether it (or the one it replaced) named none. Throws when it is damaged. */
  const markedPlaces = async (): Promise<{ readonly unnamed: boolean; readonly places: readonly IndexedPlace[] }> => {
    // Two names: a crash between giving the marker its name and removing the temp one it was written under.
    const text = await readBounded(dirtyPath, MARKER_BYTES, 2);
    markerText = text;
    if (text === OLDER_MARKER) return { unnamed: true, places: [] };
    const saved = JSON.parse(text) as {
      unnamed?: unknown;
      places?: unknown;
      checksum?: unknown;
    } | null;
    if (
      saved === null ||
      typeof saved.unnamed !== 'boolean' ||
      !Array.isArray(saved.places) ||
      saved.checksum !== checksum(saved.places, saved.unnamed)
    )
      throw new Error();
    return { unnamed: saved.unnamed, places: saved.places.map(placeOf) };
  };
  /** A sighting beside what is held for the same object: the older origin stays, and a birth time they do not agree on is unknown (stricter). */
  const joined = (before: IndexedPlace | undefined, place: IndexedPlace): IndexedPlace =>
    before === undefined
      ? place
      : { ...before, birthNs: before.birthNs && before.birthNs === place.birthNs ? before.birthNs : 0n };
  const readBounded = async (name: string, limit: number, links = 1): Promise<string> => {
    const file = await fs.openRead(name);
    try {
      if (file.identity.kind !== 'file' || file.identity.links > links || file.identity.size > limit) throw new Error();
      const bytes = await file.read(limit + 1);
      if (bytes.length > limit) throw new Error();
      return new TextDecoder().decode(bytes);
    } finally {
      await file.close();
    }
  };
  const read = async (name: string, limit: number): Promise<unknown> => JSON.parse(await readBounded(name, limit));
  const load = async (): Promise<void> => {
    if (!started) {
      // A marker this start cannot read whole may cover lost observations. Never erase that uncertainty in this epoch.
      try {
        if ((await fs.identity(dirtyPath)) !== undefined) {
          const found = await markedPlaces();
          // Held as pending and with the marker still armed: a crash before the next save ends finds the same entries again.
          for (const place of found.places) pending.set(place.key, joined(pending.get(place.key), place));
          marked = true;
          newSightings = true;
          unnamed = found.unnamed;
          tell(unnamed ? REBUILT : REPLAYED, unnamed);
        }
      } catch {
        dirtyStart = true;
      }
      started = true;
    }
    if (dirtyStart) throw Object.assign(new Error(DIRTY_FAILURE), { code: 'FENCE_DIRTY' });
    if (known !== undefined) return;
    const loaded = new Map<string, IndexedPlace>();
    const sides = new Map<string, string[]>();
    const sideKeys = new Map<string, Set<string>>();
    checkpointKeys.clear();
    pages.clear();
    corrupt.clear();
    closed.clear();
    const saved = (await read(path, maxBytes).catch((error: unknown) => {
      if ((error as { code?: string }).code === 'ENOENT') return undefined;
      throw error;
    })) as unknown;
    if (saved !== undefined) {
      const parsed = DepartedCheckpointSchema.safeParse(saved);
      if (!parsed.success) throw new Error();
      // Preserve old stronger refusals: keys already discarded by an earlier version cannot be reconstructed.
      for (const value of parsed.data.closed) closed.add(BigInt(value));
      for (const row of parsed.data.places) {
        const place = placeOf(row);
        if (loaded.has(place.key)) throw new Error();
        loaded.set(place.key, place);
        checkpointKeys.add(place.key);
      }
    }
    for (const name of [...(await fs.list(shards))].sort()) {
      const match = /^(0|[1-9]\d*)-(0|[1-9]\d*)(\.seen-[a-f0-9]{32})?\.json$/u.exec(name);
      // Stray files, noncanonical names, directories with unrelated names and interrupted writes are not history.
      if (match === null) continue;
      const bucket = `${match[1]}-${match[2]}.json`;
      try {
        const identity = await fs.identity(join(shards, name));
        if (identity === undefined) continue; // A vanished listed name is not corrupt history.
        if (identity.kind !== 'file') throw new Error();
        const page = (await read(join(shards, name), SHARD_BYTES)) as {
          places?: unknown;
          removed?: unknown;
          checksum?: unknown;
        };
        if (
          page === null ||
          !Array.isArray(page.places) ||
          !Array.isArray(page.removed) ||
          page.places.length + page.removed.length > Number(SHARD_ROWS) ||
          page.checksum !== shardChecksum(page.places, page.removed) ||
          (match[3] !== undefined && page.removed.length !== 0)
        )
          throw new Error();
        const entries = new Map<string, IndexedPlace | undefined>();
        for (const row of page.places) {
          const place = placeOf(row);
          if (shardName(place.key) !== bucket || entries.has(place.key)) throw new Error();
          entries.set(place.key, place);
        }
        for (const inode of page.removed) {
          if (typeof inode !== 'string' || !/^\d+$/u.test(inode)) throw new Error();
          const key = `${match[1]}:${inode}`;
          if (shardName(key) !== bucket || entries.has(key)) throw new Error();
          entries.set(key, undefined);
        }
        if (match[3] === undefined) pages.set(bucket, entries);
        else {
          const names = sides.get(bucket) ?? [];
          names.push(name);
          sides.set(bucket, names);
          const keys = sideKeys.get(bucket) ?? new Set<string>();
          for (const key of entries.keys()) keys.add(key);
          sideKeys.set(bucket, keys);
        }
        for (const [key, place] of entries) {
          if (place === undefined) loaded.delete(key);
          else {
            const before = loaded.get(key);
            // Fault-time observations are immutable additions, never deletion or inode-reuse proofs.
            loaded.set(
              key,
              match[3] !== undefined && before !== undefined
                ? { ...before, birthNs: before.birthNs && before.birthNs === place.birthNs ? before.birthNs : 0n }
                : place,
            );
          }
        }
      } catch (error) {
        // I/O failure says nothing about the bytes. Refuse this look and retry the complete load next time.
        if (typeof (error as { code?: unknown }).code === 'string') throw error;
        // The filename bounds every identity the unreadable page could contain. Keep other buckets available.
        corrupt.add(bucket);
      }
    }
    // Fold additions only after the complete load succeeded. Flush the union BEFORE deleting any side file.
    if ([...sides.keys()].some(bucket => !corrupt.has(bucket))) {
      const folder = await fs.openDirectory(shards);
      try {
        for (const [bucket, names] of sides) {
          if (corrupt.has(bucket)) continue;
          const page = pages.get(bucket) ?? new Map<string, IndexedPlace | undefined>();
          for (const key of sideKeys.get(bucket) ?? []) page.set(key, loaded.get(key));
          await fs.writeAtomic(join(shards, bucket), shardText(page), 0o600);
          await folder.sync();
          for (const name of names) await fs.unlink(join(shards, name));
          await folder.sync();
          pages.set(bucket, page);
          sideRows.delete(bucket);
          sideSaved.delete(bucket);
        }
      } finally {
        await folder.close();
      }
    }
    known = loaded;
  };
  const save = async (
    changes: ReadonlyMap<string, IndexedPlace | undefined>,
    observationsOnly = false,
  ): Promise<void> => {
    if (changes.size === 0 && !marked) return;
    if (
      observationsOnly &&
      (!marked || dirtyStart) &&
      [...changes].every(([key, place]) => {
        const name = shardName(key),
          page = sideRows.get(name),
          before = page?.get(key);
        return (
          place === undefined ||
          (page !== undefined &&
            before !== undefined &&
            (!before.birthNs || before.birthNs === place.birthNs) &&
            sideSaved.get(name) === shardText(page))
        );
      })
    ) {
      newSightings = false; // Every sighting in this refused look is already durable in its side shard.
      return;
    }
    await fs.mkdirp(shards, 0o700);
    const parent = await fs.openDirectory(folderPath);
    try {
      await parent.chmod(0o700);
      let synced = false;
      const mark = async (): Promise<void> => {
        if (synced || (!newSightings && !marked)) return;
        try {
          const text = markerOf(changes);
          if (!marked || (!dirtyStart && text !== markerText)) {
            if (dirtyStart) {
              // This marker is never written again in this process, so it says itself that entries may be missing from it.
              await fs.writeAtomic(limitPath, `${UNSURE}\n`, 0o600);
              await parent.sync();
              // Whole or not at all, and exclusive: an epoch already there stays even when its startup lookup failed.
              const temp = `${dirtyPath}.${epoch}.tmp`;
              await fs.unlink(temp).catch(() => undefined);
              unnamed = true;
              await fs.writeNew(temp, markerOf(changes), 0o600);
              await fs.link(temp, dirtyPath).catch((error: unknown) => {
                if ((error as { code?: string }).code !== 'EEXIST') throw error;
              });
              await fs.unlink(temp);
            } else await fs.writeAtomic(dirtyPath, text, 0o600);
            markerText = text;
          }
          marked = true;
          await parent.sync();
          synced = true;
        } catch {
          throw Object.assign(new Error(MARKER_FAILURE), { code: 'FENCE_MARKER' });
        }
      };
      const write = async (name: string, text: string): Promise<void> => {
        await mark();
        await fs.writeAtomic(name, text, 0o600);
      };
      const clean = async (): Promise<void> => {
        if (!marked || dirtyStart) return;
        if (unnamed) {
          await fs.writeAtomic(limitPath, `${REBUILT}\n`, 0o600);
          await parent.sync();
        }
        await fs.unlink(dirtyPath).catch((error: unknown) => {
          if ((error as { code?: string }).code !== 'ENOENT') throw error;
        });
        // The name is already gone even if its directory flush fails: the next save must create it again.
        marked = false;
        markerText = undefined;
        unnamed = false;
        await parent.sync();
      };
      await mark();
      const folder = await fs.openDirectory(shards);
      try {
        await folder.chmod(0o700);
        if (!observationsOnly && (await fs.identity(path)) === undefined) {
          // Bootstrap once in one bounded checkpoint; subsequent observations write only changed shards.
          const first = [...(known?.values() ?? [])];
          const text = first.length <= CHECKPOINT_LIMIT ? checkpoint(first) : '';
          // Only while no shard says anything: a shard overrides the checkpoint, so an older row there would win at the next start.
          if (corrupt.size === 0 && pages.size === 0 && text !== '' && Buffer.byteLength(text) <= maxBytes) {
            await write(path, text);
            for (const place of first) checkpointKeys.add(place.key);
            await parent.sync();
            await clean();
            newSightings = false;
            return;
          }
          await write(path, checkpoint([]));
        }
        const dirty = new Set<string>();
        const observations = new Map<string, Map<string, IndexedPlace>>();
        for (const [key, place] of changes) {
          const name = shardName(key);
          if (observationsOnly || corrupt.has(name)) {
            // Preserve new sightings beside unknown history, including across a later trusted shard repair.
            if (place !== undefined) {
              let page = sideRows.get(name);
              if (page === undefined) {
                page = new Map();
                sideRows.set(name, page);
              }
              const before = page.get(key);
              page.set(
                key,
                before === undefined
                  ? place
                  : {
                      ...before,
                      birthNs: before.birthNs && before.birthNs === place.birthNs ? before.birthNs : 0n,
                    },
              );
              observations.set(name, page);
            }
            continue;
          }
          let page = pages.get(name);
          if (page === undefined) {
            page = new Map();
            pages.set(name, page);
          }
          if (place === undefined && !checkpointKeys.has(key)) page.delete(key);
          else page.set(key, place);
          dirty.add(name);
        }
        for (const name of dirty) {
          const page = pages.get(name);
          if (page === undefined) throw new Error();
          if (page.size === 0) {
            await mark();
            await fs.unlink(join(shards, name)).catch((error: unknown) => {
              if ((error as { code?: string }).code !== 'ENOENT') throw error;
            });
            pages.delete(name);
          } else {
            await write(join(shards, name), shardText(page));
          }
        }
        for (const [name, page] of observations) {
          const text = shardText(page);
          if (sideSaved.get(name) === text) continue;
          const side = `${name.slice(0, -5)}.seen-${epoch}.json`;
          await write(join(shards, side), text);
        }
        await folder.sync();
        await parent.sync();
        await clean();
        newSightings = false;
        for (const [name, page] of observations) sideSaved.set(name, shardText(page));
      } finally {
        await folder.close();
      }
    } finally {
      await parent.close();
    }
  };
  const release = async (key: string): Promise<void> => {
    const file = witnesses.get(key);
    witnesses.delete(key);
    await file?.close();
  };
  const witness = async (place: IndexedPlace): Promise<void> => {
    if (witnessCeiling === 0) return;
    const held = witnesses.get(place.key);
    if (held !== undefined && sameBirth(place, held.identity)) return;
    if (held !== undefined) await release(place.key);
    if (witnesses.size >= witnessCeiling) {
      const oldest = witnesses.keys().next().value;
      if (oldest !== undefined) await release(oldest);
    }
    // The descriptor is an unlink witness only; no private file bytes are read. Failure gives no deletion proof.
    const file = await fs.openRead(place.path).catch(async (error: unknown) => {
      const code = (error as { code?: string }).code;
      if (code === 'EMFILE' || code === 'ENFILE') {
        // A small host limit must not leave the witness pool starving the daemon's normal opens.
        witnessCeiling = Math.floor(witnesses.size / 2);
        while (witnesses.size > witnessCeiling) {
          const oldest = witnesses.keys().next().value;
          if (oldest !== undefined) await release(oldest);
        }
      }
      return undefined;
    });
    if (file === undefined) return;
    if (keyOf(file.identity) !== place.key || !sameBirth(place, file.identity)) {
      await file.close();
      return;
    }
    witnesses.set(place.key, file);
  };
  const failure = (error: unknown): Error =>
    error instanceof Error &&
    ['FENCE_DIRTY', 'FENCE_MARKER', 'FENCE_UNSAVED'].includes((error as { code?: string }).code ?? '')
      ? error
      : Object.assign(new Error(newSightings ? (marked ? SAVE_FAILURE : MARKER_FAILURE) : DEPARTED_FAILURE), {
          code: newSightings ? (marked ? 'FENCE_UNSAVED' : 'FENCE_MARKER') : 'FENCE_DEPARTED',
        });
  const store = {
    /**
     * Shutdown waits for every queued save, also one queued while it waited, and then lets none begin: the process exits
     * next, and a save it cuts off is a crash. A failed save retains its marker and its original refusal.
     */
    async settle(): Promise<void> {
      for (let last: Promise<unknown> | undefined; last !== tail; ) {
        last = tail;
        await last;
      }
      store.stop();
    },
    stop(): void {
      stopped = true;
    },
    /** The next start on the same disk object (a test, a restart inside one process) saves again. */
    reopen(): void {
      stopped = false;
    },
    /** Only after a kernel deletion of this exact, last-linked object; an absent old path is never proof. */
    forget(identity: FileIdentity): Promise<void> {
      const run = tail.then(async () => {
        if (stopped) throw new Error(STOPPING);
        const key = keyOf(identity),
          before = known?.get(key);
        if (
          before === undefined ||
          (identity.kind !== 'directory' && identity.links > 1) ||
          !sameBirth(before, identity)
        )
          return;
        try {
          known?.delete(key);
          pending.set(key, undefined);
          await save(pending);
          pending.clear();
          await release(key);
        } catch (error) {
          throw failure(error);
        }
      });
      tail = run.catch(() => undefined);
      return run;
    },
    hold(
      places: readonly IndexedPlace[],
      declarations: readonly string[],
    ): Promise<{
      readonly departed: ReadonlyMap<string, IndexedPlace>;
      readonly closed: ReadonlySet<bigint>;
    }> {
      const run = tail.then(async () => {
        if (stopped) throw new Error(STOPPING);
        try {
          if (!witnessSized) {
            const soft = await fs.descriptorLimit?.().catch(() => undefined);
            witnessCeiling =
              soft !== undefined && Number.isFinite(soft) && soft >= 0
                ? Math.min(WITNESS_LIMIT, Math.floor(soft / 8))
                : 8;
            witnessSized = true;
          }
          try {
            await load();
          } catch (error) {
            // A failed look still saw these private objects: persist them before returning the refusal.
            for (const place of places) {
              newSightings = true;
              pending.set(place.key, joined(pending.get(place.key), place));
            }
            await save(pending, true);
            pending.clear();
            throw error;
          }
          if (known === undefined) throw new Error();
          const changes = pending;
          for (const [key, place] of changes) {
            if (place === undefined) known.delete(key);
            else {
              // Kept from a refused look or a cut-off save: it adds to the ledger, it never replaces a stricter entry. Only two
              // KNOWN birth times that differ prove another object under a reused number: the one held is gone, the new one counts.
              const before = known.get(key);
              const kept = before !== undefined && !sameBirth(before, place) ? place : joined(before, place);
              known.set(key, kept);
              changes.set(key, kept);
            }
          }
          const live = new Map(places.map(place => [place.key, place]));
          for (const [key, file] of witnesses) {
            const before = known.get(key),
              now = live.get(key);
            if (before === undefined || (now !== undefined && sameBirth(before, now))) continue;
            // nlink=0 on the retained descriptor proves NO name anywhere still reaches this exact object.
            const id = await file.stat().catch(() => undefined);
            if (id?.links === 0 && keyOf(id) === key && sameBirth(before, id)) {
              known.delete(key);
              changes.set(key, undefined);
              await release(key);
            }
          }
          const matches = (pattern: string, path: string): boolean => {
            const wanted = pattern.split('/'),
              actual = relative(home, path).split('/');
            return wanted.slice(0, actual.length).every((part, at) => part === '*' || part === actual[at]);
          };
          const sameCollection = (before: string, now: string): boolean =>
            before === now || declarations.some(pattern => matches(pattern, before) && matches(pattern, now));
          let witnessBudget = WITNESS_LIMIT;
          for (const place of places) {
            const previous = known.get(place.key);
            if (previous !== undefined && sameBirth(previous, place)) {
              if (!witnesses.has(place.key) && witnesses.size < witnessCeiling && witnessBudget-- > 0)
                await witness(place);
              const moved = { ...previous, path: place.path };
              // A new path that cannot be written waits: the entry held keeps the file private, and stays named in the marker.
              if (previous.path !== place.path && sameCollection(previous.path, place.path) && writable(moved)) {
                known.set(place.key, moved);
                changes.set(place.key, moved);
              }
              continue;
            }
            known.set(place.key, place);
            changes.set(place.key, place);
            newSightings = true;
            if (witnessBudget-- > 0) await witness(place);
          }
          await save(changes);
          pending.clear();
          const departed = new Map(
            [...known].filter(([key, before]) => {
              const now = live.get(key);
              return now === undefined || !sameCollection(before.path, now.path);
            }),
          );
          for (const name of corrupt) {
            const [device, bucket] = name.slice(0, -5).split('-').map(BigInt);
            for (let offset = 0n; offset < SHARD_ROWS; offset += 1n) {
              const inode = bucket! * SHARD_ROWS + offset,
                key = keyOf({ device: device!, inode });
              // Unknown birth time refuses this bucket even after inode reuse; no device-wide closure.
              departed.set(key, { key, device: device!, inode, birthNs: 0n, path: join(shards, name) });
            }
          }
          return { departed, closed: new Set(closed) };
        } catch (error) {
          throw failure(error);
        }
      });
      tail = run.catch(() => undefined);
      return run;
    },
  };
  RELEASE.register(store, witnesses);
  return store;
}
