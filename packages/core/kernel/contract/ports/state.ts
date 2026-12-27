import type { Result } from '@ferretry/std';
import type { StateFileDef } from '../define.ts';

/** Why a declared file could not be used (§9.3). A damaged subsystem answers `store_damaged`, never as empty. */
export interface StateDamage {
  readonly file: string;
  readonly reason:
    | 'unparsable'
    | 'no_format'
    | 'lower_format'
    | 'higher_format'
    | 'schema'
    | 'missing'
    | 'io'
    | 'upgrade_failed'
    | 'too_old';
  readonly sentence: string;
}

export type StateRead<Shape> = Result<Shape | undefined, StateDamage>;

/** A SQLite handle on a declared `sqlite` / `sqlite-cache` file. */
export interface SqliteHandle {
  query<Row>(sql: string, params?: readonly unknown[]): readonly Row[];
  run(sql: string, params?: readonly unknown[]): { readonly changes: number };
  transaction<T>(fn: () => T): T;
  close(): void;
}

/** {@link StatePort.version}: `etag` is opaque; equal etags mean the same file, unchanged. */
export interface StateVersion {
  readonly size: number;
  readonly etag: string;
  /**
   * Whether equal etags can be taken to mean the same BYTES, not merely "nothing the filesystem stamped has moved". It
   * is true only when the etag carries the file's device and nanosecond status-change time (which no caller can set
   * back) and that time is neither a whole millisecond (a coarse clock) nor within a few ticks of now (a later write in
   * the same tick would leave it as it is). A reader that skips a re-read on an equal etag must require it; absent or
   * false, the file is simply read again.
   */
  readonly settled?: boolean;
}

/** A JSONL file read line by line: every record that checked, and how many lines did not (never their text). */
export interface JsonlRecords<Shape> {
  readonly records: readonly Shape[];
  /** Lines that were not JSON, not UTF-8, too large, or failed the format check. A torn last line is counted by `checkedRecords` alone. */
  readonly unreadable: number;
  /** A checked read found an incomplete final line, still counted in unreadable. Absent: no such fact. */
  readonly tornTail?: true;
}

/** The most `tail` reads from the end of a file. */
export const MAX_STATE_TAIL_BYTES = 64 * 1024 * 1024;

/** The most one {@link StatePort.range} reads: two whole records at their cap, so any one line always fits a window. */
export const MAX_STATE_RANGE_BYTES = 2 * 1024 * 1024;

/** Where an appended line landed: its first byte, and its bytes without the newline that ends it. */
export interface StateAppended {
  readonly offset: number;
  readonly length: number;
}

/** Where an {@link StatePort.appendAll} landed: its first byte, and where the file ends after it. */
export interface StateAppendedAll {
  readonly offset: number;
  readonly end: number;
}

/** One line of a {@link StateRange}: the checked record and the bytes it occupies (its newline is not in `length`). */
export interface StateLine<Shape> {
  readonly value: Shape;
  readonly offset: number;
  readonly length: number;
}

/**
 * The whole lines inside one window of a JSONL file, each with where it sits, and the file's version when the window
 * was read, so a caller that indexed these bytes can prove they are still the ones it indexed.
 */
export interface StateRange<Shape> {
  readonly lines: readonly StateLine<Shape>[];
  /** Lines in the window that were not JSON, not UTF-8, too large, or failed the format check (never their text). */
  readonly unreadable: number;
  /**
   * Where the next window starts: just past the last whole line the window held (a bad line is passed, a line the
   * window cut is not), so it is `offset` itself when not one whole line fit and the file goes on.
   */
  readonly next: number;
  /** The window reached the end of the file: nothing more follows `next` but, perhaps, a torn last line. */
  readonly end: boolean;
  readonly version: StateVersion;
}

/**
 * `state/<id>/` and nothing else: atomic JSON/JSONL, SQLite transactions, each declared file's format check. `name`
 * fills the `*` of a collection path. Writes stamp `format` first.
 */
export interface StatePort {
  read<Shape>(file: StateFileDef<string, Shape>, name?: string): Promise<StateRead<Shape>>;
  /**
   * Replaces a file whole, atomically. A `jsonl` file takes an ARRAY of records (one line each, as `append` writes them)
   * and is swapped in on the same chain as its appends, so a log can be compacted without a reader seeing half of it.
   */
  write<Shape>(file: StateFileDef<string, Shape>, value: Shape, name?: string): Promise<void>;
  /**
   * Read-modify-write on one serialization chain per file. `fn` may be async (it runs inside the chain). Returning
   * `current` itself (the same reference) DECLINES: nothing is written and `current` is answered (today's session
   * storage: a CAS loser or an already-applied transform has no write).
   */
  update<Shape>(
    file: StateFileDef<string, Shape>,
    fn: (current: Shape | undefined) => Shape | Promise<Shape>,
    name?: string,
  ): Promise<Result<Shape, StateDamage>>;
  /** Adds one record on a line of its own, and says where the line landed (a torn last line is cut off first). */
  append<Shape>(file: StateFileDef<string, Shape>, entry: Shape, name?: string): Promise<StateAppended>;
  /**
   * Adds several records in ONE write and one flush, each on a line of its own, and says where the first began and where the file
   * now ends (`end` - `offset` is {@link encodedBytes} of the same entries). A step of a journal that must be "all or none" over a
   * crash uses it. What is true: it is one `write`, so a SIGKILL almost always leaves all of it or none of it; a SIGKILL or a power
   * cut can still leave a SHORT write of a big step, and the caller must read a length that is neither the old one nor the old plus
   * `encodedBytes` as torn. Rare, not impossible. No entries: nothing is written; a closed or cut last line is only repaired and
   * `offset` and `end` both say where the file ends.
   */
  appendAll<Shape>(
    file: StateFileDef<string, Shape>,
    entries: readonly Shape[],
    name?: string,
  ): Promise<StateAppendedAll>;
  /**
   * How many bytes {@link appendAll} will add for `entries`: every record as it is encoded, its newline counted. Pure: reads and
   * writes nothing, throws what an append would for a record that does not satisfy its file or is over the record cap. It does not
   * count the newline that closes a last line which had none (a file only this port and `appendAll` wrote never has one).
   */
  encodedBytes<Shape>(file: StateFileDef<string, Shape>, entries: readonly Shape[]): number;
  /**
   * Explicitly flushes an existing declared file and its directory chain through the state root. Creates nothing when
   * absent; any failure rejects without marking the whole subsystem damaged. A store that needs durable names calls
   * this before exposing its first handle in a daemon boot, rather than charging every ordinary append.
   */
  makeDurable(file: StateFileDef, name?: string): Promise<void>;
  /**
   * Each record in order. A line that does not parse or check is SKIPPED and reading goes on (today's journal read);
   * `records()` says how many were skipped. Only an io fault or a missing `required` file is damage.
   * The file is read a piece at a time, as the reader asks, and a record is handed out as soon as its line is complete:
   * a journal of any size costs one piece, never the whole file. A line is read whole or not at all: a writer that
   * rewrites the file's torn last line between two pieces is never glued onto what was read.
   * A fault part way (an io fault) always hands out the records before it first, then ends the read in one of two ways,
   * by the file's declaration: `onDamaged: 'subsystem'` (the default) THROWS `StoreDamagedError`; a `narrower` file ENDS QUIETLY and
   * records the damage (the next write to it re-checks and refuses while it stands). So a quiet end is not proof the
   * file was read to its end: a caller that must (a sequence owner) reads through a file that throws, or appends,
   * which refuses a damaged file. Stopping early stops the read.
   */
  lines<Shape>(file: StateFileDef<string, Shape>, name?: string): AsyncIterable<Shape>;
  /**
   * A cheap identity of one file from a single `lstat` (no read): its size and an etag that moves on any rewrite or
   * append, so a reader can tell "unchanged since I last looked" without re-reading a journal. `undefined` when absent.
   */
  version(file: StateFileDef, name?: string): Promise<StateVersion | undefined>;
  /**
   * Every line checked on its own (a log, a journal): a bad line is skipped and counted rather than damaging the file,
   * so one torn or hand-edited line never hides the rest. A missing file is no records.
   */
  records<Shape>(file: StateFileDef<string, Shape>, name?: string): Promise<JsonlRecords<Shape>>;
  /**
   * A whole JSONL log for a decision: absence is `ok(undefined)`, I/O and over-limit reads are errors, and every
   * malformed or torn record is counted. Checks the declared format without upgrading; never applies a narrower
   * damage policy or silently drops a window prefix. Purely a look: no answer of it marks the file damaged.
   * Reads at most `maxBytes + 1` bytes, with `maxBytes` from 1 to {@link MAX_STATE_TAIL_BYTES}.
   */
  checkedRecords<Shape>(
    file: StateFileDef<string, Shape>,
    options: { readonly maxBytes: number; readonly name?: string },
  ): Promise<StateRead<JsonlRecords<Shape>>>;
  /**
   * The same, over only the last `maxBytes` of the file (at most {@link MAX_STATE_TAIL_BYTES}): a line cut by the
   * window's start is dropped, not counted. Reads no more than that from disk.
   */
  tail<Shape>(
    file: StateFileDef<string, Shape>,
    options: { readonly maxBytes: number; readonly name?: string },
  ): Promise<JsonlRecords<Shape>>;
  /**
   * The whole lines inside `[offset, offset + length)` of a JSONL file (`length` is 1 to {@link MAX_STATE_RANGE_BYTES}):
   * reads no more than that from disk, whatever the file's size. `offset` is where a line begins (an `offset` inside a
   * line yields what that line's tail happens to be: the caller proves every line it takes). A line the window cuts is
   * left for the next one; the file's last line with no newline counts only if it parses. `undefined` when the file
   * is absent. A fault is always thrown (a cursor cannot truthfully read an unreadable window as "no more").
   */
  range<Shape>(
    file: StateFileDef<string, Shape>,
    options: { readonly offset: number; readonly length: number; readonly name?: string },
  ): Promise<StateRange<Shape> | undefined>;
  list(file: StateFileDef): Promise<readonly string[]>;
  /** Own opaque named trees only. Metadata of the entry itself via lstat; a symlink is never followed. */
  stat(
    file: StateFileDef,
    name: string,
  ): Promise<{ readonly kind: 'file' | 'directory' | 'symlink'; readonly modifiedMs: number } | undefined>;
  /**
   * Own opaque named trees only. What is directly inside one directory of the tree (never followed into a link, and a
   * link there is a `symlink` entry): `[]` when the directory is absent or is itself not a plain directory. A walk of
   * the whole tree is the caller's loop, so it can bound it.
   */
  entries(
    file: StateFileDef,
    name: string,
  ): Promise<readonly { readonly name: string; readonly kind: 'file' | 'directory' | 'symlink' }[]>;
  /** Own opaque named trees only. Plain rmdir: never recursive, refuses links and nonempty directories. */
  removeEmptyDirectory(file: StateFileDef, name: string): Promise<void>;
  /** Own opaque named trees only. Exclusive mkdir, mode 0700; any existing entry is refused. */
  createPrivateDirectory(file: StateFileDef, name: string): Promise<void>;
  /** Opaque named trees refuse symlink parents below the configured home; a link at the home itself is allowed. */
  remove(file: StateFileDef, name?: string): Promise<void>;
  sqlite(file: StateFileDef, name?: string): SqliteHandle;
  /**
   * The absolute path of one of THIS plugin's own declared `opaque` state files (today's `tmux.sock` under
   * `state/terminals/`), for a child that makes or opens the file itself; or of one of its own `jsonl` record files whose
   * declaration says {@link StateFileDef.outsideReader}, ONLY to name it to that reader: it opens, creates and checks
   * nothing, the port stays the one writer, and the path never goes to a browser or a log line. An opaque def whose path ends `/*` is a
   * NAMED TREE: its name may be path-safe segments (`F12/turns/turn-001.md`, today's Conversation files), written
   * with `write` and handed on by this path. Any other file, or an undeclared one,
   * throws: a path is never handed out for a file the port reads and writes (but the marked record file above), nor for
   * another plugin's.
   */
  pathOf(file: StateFileDef, name?: string): string;
  /**
   * A private file or folder of THIS plugin's that something OUTSIDE the daemon made (a child at {@link pathOf}: a
   * browser profile, a tmux socket, a harness-refreshed credential) now exists or was replaced: the fence index looks at
   * it again before this returns, so a root call made after it cannot reach an alias of the new file (a hard link, a bind
   * mount) from the snapshot kept before. A file no private place touches costs nothing. Without this call such a file is
   * pinned only at the index's next look, within 250 ms. Rejects `private_unpinned` (503) when the look cannot be made: the
   * file is on disk, but no root opens anything until a look succeeds. Only an `opaque` file.
   */
  pinMade(file: StateFileDef, name?: string): Promise<void>;
  /** Whether this subsystem is damaged, and which files. */
  damaged(): readonly StateDamage[];
}
