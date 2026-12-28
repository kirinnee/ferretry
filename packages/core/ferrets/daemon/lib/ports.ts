import type { SessionId } from './session-id.ts';

import type { EventPointer, IndexedSession, JournalFingerprint, RebuildPlan } from './storage-types.ts';

export interface ClockPort {
  now(): string;
}

interface DirectoryEntry {
  readonly name: string;
  readonly directory: boolean;
  /**
   * True only for an ordinary file — never a symlink, socket, device or FIFO.
   *
   * `!directory` is NOT the same question. A decision that admits a named file by name, as the state
   * home's marker-absent recovery does, would otherwise admit a SYMLINK wearing that name, and the
   * bytes it resolves to belong to whoever planted it. So the classification is carried from the
   * directory read itself, where the kind is already known, rather than re-derived by a caller that
   * would have to open the path to ask — and opening is exactly what must not happen, because a
   * FIFO left at that name would block the daemon's bootstrap instead of failing it.
   *
   * Optional so a narrower stand-in need not classify what it does not model. Production always
   * answers it, and every caller that depends on the distinction demands `=== true`, so an absent
   * bit refuses rather than passes.
   */
  readonly regularFile?: boolean;
}

interface FileInformation extends JournalFingerprint {
  readonly mode: number;
}

interface DurableAppend {
  readonly byteOffset: number;
  readonly byteLength: number;
  readonly fingerprint: JournalFingerprint;
}

/**
 * What an append to an already-existing file found.
 *
 * A result union rather than thrown errors: `lib` stays types-only, and the caller is forced to
 * decide what an absent or swapped journal means instead of inheriting a recreated one by default.
 */
type DurableAppendOutcome =
  | { readonly kind: 'appended'; readonly append: DurableAppend }
  | { readonly kind: 'absent' }
  | { readonly kind: 'replaced' };

/** Text, and the identity (device, inode, size, change times) of the file it came from. */
interface IdentifiedText {
  readonly text: string;
  readonly identity: string;
}

export interface FileSystemPort {
  ensureDirectory(path: string, mode: number): Promise<void>;
  setMode(path: string, mode: number): Promise<void>;
  listDirectory(path: string): Promise<readonly DirectoryEntry[]>;
  readText(path: string): Promise<string | undefined>;
  /**
   * A file's text together with the identity of the very file it was read from — what {@link identity}
   * reports for that file until it is replaced or changed. Optional: a filesystem without it is read in
   * full every time, which is always correct and only slower.
   */
  readTextIdentified?(path: string): Promise<IdentifiedText | undefined>;
  /**
   * The identity of what `path` names now, by ONE `stat` and no containment walk; `undefined` when it
   * names nothing. Only ever compared with an identity {@link readTextIdentified} returned, which is what
   * makes skipping the walk safe: an identity the walk once proved still names that same proved file.
   */
  identity?(path: string): Promise<string | undefined>;
  readChunks(path: string, chunkSize: number, offset?: number): AsyncIterable<Uint8Array>;
  readSlice(path: string, offset: number, length: number): Promise<Uint8Array | undefined>;
  information(path: string): Promise<FileInformation | undefined>;
  writeTextAtomic(path: string, text: string): Promise<void>;
  /** Creates an empty file, refusing an existing path. Durable: the file and its directory are fsynced. */
  createFileExclusive(path: string, mode: number): Promise<JournalFingerprint>;
  appendLineDurable(path: string, line: string): Promise<DurableAppend>;
  /** Appends only to the exact file `expect` names. Never creates one, never follows a replacement. */
  appendLineToExisting(path: string, line: string, expect: JournalFingerprint): Promise<DurableAppendOutcome>;
  removeFile(path: string): Promise<void>;
  sweepTemporaryFiles(): Promise<void>;
}

/** A session's row as it should be, and the row the index file held when what it was made from was read. */
export interface SessionRefresh {
  readonly session: IndexedSession;
  readonly seen: IndexedSession | undefined;
}

export interface SessionIndex {
  replaceAll(plan: RebuildPlan): void;
  replaceSession(session: IndexedSession, events: readonly EventPointer[]): void;
  refreshSession(session: IndexedSession): void;
  /**
   * Writes, in ONE commit, the rows that differ from what the file holds, and says which. Nothing differs: nothing is
   * written. A row the file no longer holds as `seen` was changed by somebody else since, and is left as it is.
   */
  refreshChanged(rows: readonly SessionRefresh[]): readonly SessionId[];
  appendEvent(session: IndexedSession, event: EventPointer): void;
  appendEvents(session: IndexedSession, events: readonly EventPointer[]): void;
  findSession(id: SessionId): IndexedSession | undefined;
  listSessions(): readonly IndexedSession[];
  /** Every row read from the file itself, past any copy in memory, which takes over what the file says. */
  storedSessions(): readonly IndexedSession[];
  eventPointers(id: SessionId, afterSequence: number, limit: number): readonly EventPointer[];
  /** The newest pointers across this daemon's complete session index, bounded before bytes are read. */
  fleetEventPointers(limit: number): readonly EventPointer[];
  countEvents(id: SessionId): number;
  removeSession(id: SessionId): void;
  /** Persists every write still queued, then releases the index. */
  close(): Promise<void>;
}

export interface SerialExecutor {
  run<T>(key: string, work: () => Promise<T>): Promise<T>;
  runExclusive<T>(work: () => Promise<T>): Promise<T>;
}

/**
 * A {@link SerialExecutor} that can also queue exclusive work BEHIND keyed work.
 *
 * `runExclusiveYielding` is exclusive once it runs, exactly as `runExclusive` is, but while it only waits
 * it holds no barrier: keyed work queued after it still runs first. It is for read-side reconciliation —
 * a live feed's backlog proof — which must never make a session write wait for a pass that has not
 * started yet.
 */
export interface YieldingSerialExecutor extends SerialExecutor {
  runExclusiveYielding<T>(work: () => Promise<T>): Promise<T>;
  /**
   * Keyed work that holds SEVERAL keys at once: it starts when every named key's queue (and any exclusive pass) ahead
   * of it has drained, and keeps all of them until `work` settles. The keys are claimed in one synchronous step, so
   * two callers naming the same keys in a different order cannot wait on each other, and a pass that is already
   * waiting for the first key cannot be waited on by the second (which a nested `run` inside `run` would do).
   */
  runAcross<T>(keys: readonly string[], work: () => Promise<T>): Promise<T>;
}
