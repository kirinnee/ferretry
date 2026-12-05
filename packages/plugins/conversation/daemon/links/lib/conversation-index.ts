import { createHash } from 'node:crypto';
import {
  HARNESS_HISTORY_READ_MAX_BYTES,
  type HarnessHistoryFiles,
  type HarnessHistoryKind,
  type ConversationSource,
  recordedHarnessOf,
} from '@ferretry/core-ferrets/contract';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { SqliteHandle } from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';
import { CONVERSATION_NAME_MAX, type LinkableConversation } from '../../../contract/index.ts';
import type { TranscriptEvent, TranscriptHarness } from '../../reader/lib/transcript/types.ts';
import { byHarnessFamily } from '../../seams/harness-family.ts';
import { describeConversation, type DescribedConversation } from './conversation-describer.ts';
import { isOwnerMessage } from '../../reader/lib/transcript/owner.ts';
import { codexIndexNames, type TranscriptNames, transcriptNames } from './conversation-name.ts';
import { spokenMessages, spokenSources, truncateText, writtenSources } from './conversation-text.ts';
import {
  cleanTitle,
  fileTitle,
  hasCredentialCue,
  type ScrubText,
  scrubShown,
  type TitleAuthor,
} from './conversation-title.ts';

/**
 * THE CONVERSATION INDEX (shared-history design §3.3): one row per transcript file of every history Conversation lists,
 * kept current by an incremental updater, so a listing is one indexed query instead of a read of every transcript.
 *
 * Read-only on transcripts by construction: the only handle on a transcript is {@link HarnessHistoryFiles}, which has
 * no write. The index file itself is a cache (`sqlite-cache`): a layout it does not recognise is dropped and rebuilt.
 *
 * What a file costs the updater:
 *   unchanged (size and mtime the same)       nothing — a stat that the directory listing already made
 *   grew, same first 4 KiB                    only the bytes after the last record already read
 *   new, rewritten, or grew with a new head   its first {@link HEAD_READ_BYTES} and last {@link TAIL_READ_BYTES}, never the
 *                                             whole file, and its turn count is a floor when the middle was skipped
 *   gone                                      its row is dropped
 */

/** How much of a new or rewritten transcript is read from its start: the folder, the first message, the first names. */
const HEAD_READ_BYTES = 256 * 1024;
/** And from its end: the latest message, the model, the last activity, the latest names. */
const TAIL_READ_BYTES = 1024 * 1024;
/**
 * The end is read in two steps: this much first, which holds the latest message of nearly every conversation, and the full
 * {@link TAIL_READ_BYTES} only when it holds none (a long run of tool work). Parsing is what a cold build costs, so a tail
 * that is nearly always enough is read at a quarter of the price.
 */
const TAIL_NARROW_BYTES = 256 * 1024;
/** A head that holds no message (a first record carrying a huge paste) is read this far instead, once. */
const HEAD_WIDE_READ_BYTES = 4 * 1024 * 1024;
/** What the first-bytes hash covers. */
const HASH_BYTES = 4096;
/** The largest appended run read as a delta; more than this is re-read from its two ends instead. */
const DELTA_READ_MAX_BYTES = 4 * 1024 * 1024;
/** A refresh newer than this is reused by a listing. */
const INDEX_FRESH_MS = 5_000;
/** The longest a listing waits for a refresh of an already built index before it answers with what it has. */
const INDEX_WAIT_MS = 250;
/** Files described at once: reads overlap, parses and writes take turns. */
const CONCURRENCY = 8;
/** Rows written per transaction. */
const BATCH_ROWS = 64;
/** The most levels of folders below a Codex `sessions` (`YYYY/MM/DD`, with room). */
const CODEX_MAX_DEPTH = 4;
/** Folders listed at once in a walk: listing is waiting on the disk, so several at a time cost one wait. */
const WALK_CONCURRENCY = 16;
const CODEX_INDEX = 'session_index.jsonl';
const CODEX_INDEX_READ_MAX_BYTES = 1024 * 1024;
const ROLLOUT_ID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/iu;
/** Bump when a column or what a column holds changes: the cache is dropped and rebuilt. */
const LAYOUT = '3';
/**
 * Bump when the RULE that makes a fallback title (`file_title`, from the first message) changes: every cached row is then read
 * again once, so a conversation indexed under the old rule gets the new title. Unlike `LAYOUT` nothing is dropped: a row's ferret
 * name and title (an owner's Rename included) are carried over. The row's title is made again with the precedence a fresh index
 * gives it (a /rename, else a generated title, else the first message), from names found by one read of the WHOLE transcript
 * (`#wholeNames`), so a /rename in the middle of a long transcript is found. A guess from the cached words is never made.
 * A cached title is replaced ONLY past one guard (`#scanComplete`, shared by every way a stale row is read): the read reached the
 * size the walk saw and the file still has that size and modified time. Otherwise the cached title stays and the row stays stale.
 */
const TITLE_RULE = '2';
/** A row's `size` while its fallback title waits to be made again: no file can match it. */
const STALE_SIZE = -1;
const NAME_FALLBACK_MAX = 60;
/** What a row is called when nothing readable is left to name it by (every word of it was masked). */
const UNTITLED_NAME = 'Conversation';

/** One tree of transcripts the index reads: which harness wrote it, what parses it, and the read-only view of it. */
export interface IndexSource {
  /** The harness plugin's key (`claude-code`, `codex`). */
  readonly harness: string;
  readonly parser: TranscriptHarness;
  readonly kind: HarnessHistoryKind;
  readonly label: string;
  readonly files: HarnessHistoryFiles;
}

/** The ferret that runs, or ran, a harness conversation, by `"<harness>:<conversation id>"`. */
export type FerretConversationNames = ReadonlyMap<
  string,
  {
    readonly ferret: string;
    readonly name: string;
    /** The ferret's task title (Ferrets' record), and who chose it; absent when it has none. */
    readonly title?: string;
    readonly titleSource?: 'owner' | 'auto';
  }
>;

/** Opens the vault's values for one read and hands `work` the scrub that masks them (the kernel's read-scoped redaction). */
export type ScrubBatch = <T>(work: (scrub: ScrubText) => T) => Promise<T>;

/** What a title scrub does with no vault: nothing (a test); the credential shapes are dropped whatever the vault says. */
const NO_VALUES: ScrubText = text => text;

/** What the index needs of a parser: a text in, its events out. Where the parse runs (and how it paces itself) is the caller's. */
export interface IndexParser {
  parse(input: {
    readonly text: string;
    readonly source: string;
    readonly endOfInput: true;
  }): Promise<{ readonly events: readonly TranscriptEvent[] }>;
}

export interface ConversationIndexNeeds {
  readonly sqlite: () => SqliteHandle;
  readonly sources: () => Promise<readonly IndexSource[]>;
  readonly ferretNames: () => Promise<FerretConversationNames>;
  /**
   * Whether the snapshot {@link ferretNames} gives is the WHOLE registry (loaded, every record read). Only then may a full refresh
   * clear a ferret or an owner's title from a conversation the snapshot lacks; otherwise it clears nothing (offers still run). Asked
   * BEFORE the snapshot is read, so a registry that finishes loading in between is never taken as complete for a snapshot read
   * early. Absent: complete (a test).
   */
  readonly rosterComplete?: () => Promise<boolean>;
  readonly parsers: Readonly<Record<TranscriptHarness, IndexParser>>;
  readonly nowMs: () => number;
  /** Waits `ms`. Absent: a listing waits for its refresh to finish, however long (a test). */
  readonly sleep?: (ms: number) => Promise<void>;
  readonly yieldToLoop?: () => Promise<void>;
  readonly warn?: (message: string) => void;
  /** Every title is scrubbed before it is stored, in ONE read per batch of rows. Absent: no vault values (a test). */
  readonly scrubbing?: ScrubBatch;
  /**
   * Offers Ferrets a title made from the conversation (`adoptTitle`, in-process): only for a ferret whose title is not the
   * owner's. Absent: nothing is offered.
   */
  readonly adoptTitle?: (ferret: string, title: string) => Promise<'adopted' | 'kept'>;
}

/** A row as the index holds it. */
interface Row {
  readonly harness: string;
  readonly kind: HarnessHistoryKind;
  readonly label: string;
  readonly path: string;
  readonly id: string;
  readonly size: number;
  readonly mtime_ms: number;
  readonly scanned: number;
  readonly head_sha: string;
  readonly ok: number;
  readonly project: string;
  readonly file_title: string | null;
  readonly index_title: string | null;
  readonly title: string | null;
  readonly ferret_id: string | null;
  readonly ferret_name: string | null;
  /** The ferret's own task title, scrubbed, and whether the owner chose it (1) or the conversation did (0). */
  readonly ferret_title: string | null;
  readonly ferret_title_owner: number;
  readonly preview: string;
  readonly latest: string | null;
  readonly first_at: number;
  readonly last_at: number;
  readonly turns: number;
  readonly turns_at_least: number;
  readonly model: string | null;
  readonly hay: string;
  /** Described by its hand-off pointer lines as written, because every message it holds is one. */
  readonly written: number;
}

type RowInput = Omit<Row, 'hay' | 'title' | 'written'> & {
  /** What a title is made from, not yet scrubbed: scrubbed with the rest of its batch, then written as `file_title`. */
  readonly titleParts?:
    | {
        readonly name?: string | undefined;
        readonly nameBy?: TitleAuthor | undefined;
        readonly firstMessage?: string | undefined;
      }
    | undefined;
  /**
   * `preview` and `latest` are the messages AS WRITTEN (lines kept, not cut short): they are masked with the batch too, because a row
   * is shown wherever a title is, and only then made one line and cut to the preview length.
   */
  readonly fresh?: true | undefined;
  readonly written?: number | undefined;
  readonly hay?: string | undefined;
  readonly title?: string | null | undefined;
};

/**
 * A fresh row's `preview` and `latest` as they are stored: each masked from the whole message, THEN on one line, THEN cut. A
 * `latest` that masks to nothing, or to the preview, is not kept (the wire refuses an empty one).
 */
function shownRow(row: { readonly preview: string; readonly latest: string | null }, scrub: ScrubText) {
  const preview = scrubShown(row.preview, scrub);
  const latest = row.latest === null ? '' : scrubShown(row.latest, scrub);
  return { preview, latest: latest === '' || latest === preview ? null : latest };
}

/** What the walk compares a file against, without loading the row. */
interface Stamp {
  readonly path: string;
  readonly size: number;
  readonly mtime_ms: number;
}

/** What a listing asks the index for. `words` are lower-case already. */
export interface IndexQuery {
  readonly harness?: string | undefined;
  /** Only these kinds (and the newest copy among them wins). Absent: all. */
  readonly kinds?: readonly HarnessHistoryKind[] | undefined;
  readonly words?: readonly string[] | undefined;
  readonly sinceMs?: number | undefined;
  /** The page's size; absent: every match. */
  readonly limit?: number | undefined;
  /** A `next` this index gave: the rows after it. Absent: the first page, which also counts what matches. */
  readonly cursor?: string | undefined;
}

/** A cursor this index did not give: the caller named it, so it is refused, never guessed at. */
export class BadCursor extends Error {
  constructor() {
    super('that cursor is not one this list gave');
  }
}

/** Where a page stops: the last row's activity and row id, the keyset the next page starts after. */
const cursorOf = (row: { readonly last_at: number; readonly rid: number }): string =>
  Buffer.from(`${String(row.last_at)}.${String(row.rid)}`).toString('base64url');
const readCursor = (cursor: string): { readonly lastAt: number; readonly rid: number } => {
  const [lastAt, rid, ...rest] = Buffer.from(cursor, 'base64url').toString().split('.');
  if (rest.length > 0 || !/^-?\d{1,16}$/u.test(lastAt ?? '') || !/^\d{1,16}$/u.test(rid ?? '')) throw new BadCursor();
  return { lastAt: Number(lastAt), rid: Number(rid) };
};
/** Rows one slice of filling the search table writes. */
const SEARCH_FILL_ROWS = 500;
/** What a trigram index can find: a word of three characters or more; shorter ones are looked for in the rows already narrowed. */
const TRIGRAM_MIN = 3;

/** A conversation as the index answers it: the wire fields, and where its file is. */
export interface IndexedConversation {
  /** The wire row; its `harness` is the harness plugin's key. */
  readonly row: LinkableConversation;
  readonly harness: string;
  readonly kind: HarnessHistoryKind;
  readonly label: string;
  readonly path: string;
  readonly parser: TranscriptHarness;
}

export interface IndexAnswer {
  readonly conversations: readonly IndexedConversation[];
  /** What matches in all; counted for a first page only. */
  readonly matched: number | undefined;
  /** The cursor of the page after this one; absent on the last. */
  readonly next: string | undefined;
  readonly skipped: number;
  /** `skipped` split by harness; empty when nothing was skipped. */
  readonly skippedBy: Readonly<Record<string, number>>;
}

/** The text a search word is looked for in, lower-cased as the matcher always did. */
const hayOf = (parts: {
  readonly ferretName?: string | null | undefined;
  readonly title?: string | null | undefined;
  readonly preview: string;
  readonly latest?: string | null | undefined;
  readonly project: string;
}): string =>
  [parts.ferretName ?? '', parts.title ?? '', parts.preview, parts.latest ?? '', parts.project]
    .join('\n')
    .toLowerCase();

const sha = (bytes: Uint8Array): string => createHash('sha1').update(bytes).digest('hex');
const decode = (bytes: Uint8Array): string => new TextDecoder('utf-8').decode(bytes);
const sourceKeyOf = (source: { harness: string; kind: string; label: string }): string =>
  `${source.harness}\u0000${source.kind}\u0000${source.label}`;

/** `work` over every item, at most `limit` at a time. */
async function inParallel<T>(items: readonly T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const lane = async (): Promise<void> => {
    for (let index = next++; index < items.length; index = next++) await work(items[index] as T);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
}

/** Where the last complete record of `bytes` ends (just past its last newline), or `0`. */
function lastRecordEnd(bytes: Uint8Array): number {
  const at = bytes.lastIndexOf(0x0a);
  return at < 0 ? 0 : at + 1;
}

/**
 * Where the records of `bytes` that are COMPLETE end, which is where the next read starts. A record is complete at its
 * newline — or, for the last one a writer has not yet terminated, as soon as it is a whole JSON object (an object that
 * parses was fully written; the newline that follows is a blank line). Counting such a record and then starting the next read
 * before it would read it again and count it twice. A half-written record stays out until the rest of it arrives.
 */
function completeRecordsEnd(bytes: Uint8Array): number {
  const terminated = lastRecordEnd(bytes);
  const rest = decode(bytes.subarray(terminated)).trim();
  if (!rest.startsWith('{')) return terminated;
  try {
    JSON.parse(rest);
    return bytes.length;
  } catch {
    return terminated;
  }
}

/** The last instant of `events`, and the model they last name. */
function activity(events: readonly TranscriptEvent[]): { first?: number; last?: number; model?: string } {
  let first: number | undefined;
  let last: number | undefined;
  let model: string | undefined;
  for (const event of events) {
    if (event.kind === 'usage' && event.usage.model !== undefined) model = event.usage.model;
    if (event.kind === 'settings' && event.settings.model !== undefined) model = event.settings.model;
    const at = event.timestamp === undefined ? Number.NaN : Date.parse(event.timestamp);
    if (Number.isNaN(at)) continue;
    if (first === undefined || at < first) first = at;
    if (last === undefined || at > last) last = at;
  }
  return {
    ...(first === undefined ? {} : { first }),
    ...(last === undefined ? {} : { last }),
    ...(model === undefined ? {} : { model }),
  };
}

/** A file the walk found: its place in its tree, and what the listing that found it said about it. */
interface Found {
  readonly path: string;
  readonly size: number;
  readonly mtimeMs: number;
  readonly nameId: string;
}

interface Work {
  readonly source: IndexSource;
  readonly found: Found;
  readonly old: Row | undefined;
}

/**
 * The title a row goes by. The owner's own title on the ferret first; then a name the CLI gave (Codex's thread index, the
 * transcript's own: `/rename`, then the title it generated), then the one made from the first message; a title the conversation
 * gave the ferret earlier last (it is only ever one of those, offered back).
 */
const titleOf = (row: {
  readonly ferret_title: string | null;
  readonly ferret_title_owner: number;
  readonly index_title: string | null;
  readonly file_title: string | null;
}): string | null =>
  (row.ferret_title_owner === 1 ? row.ferret_title : null) ?? row.index_title ?? row.file_title ?? row.ferret_title;

/** What a conversation with no title is called: its folder when the first message is only a hand-off pointer, else its opening words. */
const untitledName = (row: {
  readonly written: number;
  readonly project: string;
  readonly preview: string;
}): string => {
  const folder = row.project.split(/[\\/]/u).findLast(part => part !== '') ?? '';
  if (row.written === 1 && folder !== '') return folder;
  // An opening that names a credential is not shown as the name either: the words after the cue may be the secret's.
  return hasCredentialCue(row.preview) ? UNTITLED_NAME : truncateText(row.preview, NAME_FALLBACK_MAX);
};

export class ConversationIndex {
  #db: SqliteHandle | undefined;
  #running: Promise<void> | undefined;
  /** Rows were written or dropped since the winners were last settled. */
  #changed = false;
  #lastDoneMs: number | undefined;
  #sources: ReadonlyMap<string, IndexSource> = new Map();
  /** Rows of the search table not yet filled: the rowids after `next` up to `end`. Absent once it holds every row. */
  #fill: { next: number; end: number } | undefined;
  /** Whether the search table exists here: false where it could not be made, and then a search compares every row. */
  #searchTable = true;

  constructor(private readonly needs: ConversationIndexNeeds) {}

  // ─── storage ──────────────────────────────────────────────────────────────────────────────────────────────────

  #open(): SqliteHandle {
    if (this.#db !== undefined) return this.#db;
    const db = this.needs.sqlite();
    db.run('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
    const layout = db.query<{ v: string }>("SELECT v FROM meta WHERE k = 'layout'")[0]?.v;
    if (layout !== LAYOUT) {
      db.run('DROP TABLE IF EXISTS conv_fts');
      db.run('DROP TABLE IF EXISTS conv');
      db.run('DROP TABLE IF EXISTS index_names');
      db.run('DELETE FROM meta');
    }
    db.run(`CREATE TABLE IF NOT EXISTS conv (
      harness TEXT NOT NULL, kind TEXT NOT NULL, label TEXT NOT NULL, path TEXT NOT NULL, id TEXT NOT NULL,
      size INTEGER NOT NULL, mtime_ms INTEGER NOT NULL, scanned INTEGER NOT NULL, head_sha TEXT NOT NULL, ok INTEGER NOT NULL,
      project TEXT NOT NULL, file_title TEXT, index_title TEXT, title TEXT, ferret_id TEXT, ferret_name TEXT,
      ferret_title TEXT, ferret_title_owner INTEGER NOT NULL DEFAULT 0,
      preview TEXT NOT NULL, latest TEXT, first_at INTEGER NOT NULL, last_at INTEGER NOT NULL,
      turns INTEGER NOT NULL, turns_at_least INTEGER NOT NULL, model TEXT, hay TEXT NOT NULL,
      win INTEGER NOT NULL DEFAULT 1, written INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (harness, kind, label, path)
    )`);
    db.run('CREATE INDEX IF NOT EXISTS conv_by_id ON conv (harness, id)');
    db.run('CREATE INDEX IF NOT EXISTS conv_by_last ON conv (last_at DESC)');
    db.run('CREATE INDEX IF NOT EXISTS conv_by_win ON conv (win, last_at DESC)');
    // The search: a trigram index over `hay` finds a substring without reading every row, kept by two triggers (an UPDATE never
    // changes `hay`; a write is a DELETE then an INSERT, so the delete one fires). A table that is new beside rows already held
    // (the cache is kept, not dropped) is FILLED in slices by `#fillSearch`; until it has been, a search uses `instr` instead.
    const searchHeld =
      db.query<{ n: number }>("SELECT count(*) AS n FROM sqlite_master WHERE name = 'conv_fts'")[0]?.n === 1;
    // The table, both triggers and the fill's start are ONE transaction: a stop between them cannot leave an empty table marked
    // complete. Where the build has no trigram tokenizer (or the table cannot be made at all) the search is left out, not the
    // index: the triggers are dropped so a write never reaches a table that is not there, and a search uses `instr`.
    try {
      db.transaction(() => {
        db.run("CREATE VIRTUAL TABLE IF NOT EXISTS conv_fts USING fts5(hay, tokenize='trigram')");
        db.run(
          'CREATE TRIGGER IF NOT EXISTS conv_search_in AFTER INSERT ON conv BEGIN INSERT INTO conv_fts (rowid, hay) VALUES (new.rowid, new.hay); END',
        );
        db.run(
          'CREATE TRIGGER IF NOT EXISTS conv_search_out AFTER DELETE ON conv BEGIN DELETE FROM conv_fts WHERE rowid = old.rowid; END',
        );
        if (!searchHeld) {
          const end = db.query<{ n: number | null }>('SELECT max(rowid) AS n FROM conv')[0]?.n ?? null;
          if (end !== null)
            db.run("INSERT OR REPLACE INTO meta (k, v) VALUES ('fill_next', '0'), ('fill_end', ?)", [String(end)]);
        }
      });
    } catch (cause) {
      this.#searchTable = false;
      try {
        db.run('DROP TRIGGER IF EXISTS conv_search_in');
        db.run('DROP TRIGGER IF EXISTS conv_search_out');
      } catch {
        // Nothing more can be done: the failure above is the one said.
      }
      this.needs.warn?.(
        `conversation index: the search table could not be made, so a search reads every row instead (${cause instanceof Error ? cause.message : String(cause)})`,
      );
    }
    const fillNext = this.#searchTable
      ? db.query<{ v: string }>("SELECT v FROM meta WHERE k = 'fill_next'")[0]?.v
      : undefined;
    const fillEnd = this.#searchTable
      ? db.query<{ v: string }>("SELECT v FROM meta WHERE k = 'fill_end'")[0]?.v
      : undefined;
    this.#fill =
      fillNext === undefined || fillEnd === undefined ? undefined : { next: Number(fillNext), end: Number(fillEnd) };
    db.run(
      'CREATE TABLE IF NOT EXISTS index_names (source TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (source, id))',
    );
    db.run("INSERT OR REPLACE INTO meta (k, v) VALUES ('layout', ?)", [LAYOUT]);
    if (db.query<{ v: string }>("SELECT v FROM meta WHERE k = 'title_rule'")[0]?.v !== TITLE_RULE)
      db.transaction(() => {
        // No stamp can match a file again, and `scanned = 0` keeps an append from being folded onto the old title (`#delta`).
        db.run('UPDATE conv SET size = ?, mtime_ms = -1, scanned = 0', [STALE_SIZE]);
        db.run("INSERT OR REPLACE INTO meta (k, v) VALUES ('title_rule', ?)", [TITLE_RULE]);
      });
    // Rows written (or dropped) by a run that stopped before it settled the winners: they are settled by the next one.
    this.#changed = db.query<{ v: string }>("SELECT v FROM meta WHERE k = 'winners_dirty'")[0]?.v === '1';
    this.#db = db;
    return db;
  }

  /** Whether a full build has completed at least once, here or in an earlier run: a listing waits for none before that. */
  get built(): boolean {
    return this.#open().query<{ v: string }>("SELECT v FROM meta WHERE k = 'built'")[0]?.v === '1';
  }

  /** Rows are about to be dropped: the winners must be settled again, even by a later run if this one stops first. */
  #markChanged(): void {
    this.#changed = true;
    this.#open().run("INSERT OR REPLACE INTO meta (k, v) VALUES ('winners_dirty', '1')");
  }

  #write(rows: readonly RowInput[]): void {
    if (rows.length === 0) return;
    this.#changed = true;
    const db = this.#open();
    db.transaction(() => {
      // In the transaction of the rows: they and the need to settle their winners are saved together, or neither is.
      db.run("INSERT OR REPLACE INTO meta (k, v) VALUES ('winners_dirty', '1')");
      for (const input of rows) {
        const title = input.title ?? titleOf(input);
        const hay =
          input.hay ??
          hayOf({
            ferretName: input.ferret_name,
            title,
            preview: input.preview,
            latest: input.latest,
            project: input.project,
          });
        db.run('DELETE FROM conv WHERE harness = ? AND kind = ? AND label = ? AND path = ?', [
          input.harness,
          input.kind,
          input.label,
          input.path,
        ]);
        db.run(
          `INSERT INTO conv (harness, kind, label, path, id, size, mtime_ms, scanned, head_sha, ok, project, file_title,
             index_title, title, ferret_id, ferret_name, ferret_title, ferret_title_owner, preview, latest, first_at, last_at, turns,
             turns_at_least, model, hay, written)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            input.harness,
            input.kind,
            input.label,
            input.path,
            input.id,
            input.size,
            input.mtime_ms,
            input.scanned,
            input.head_sha,
            input.ok,
            input.project,
            input.file_title,
            input.index_title,
            title,
            input.ferret_id,
            input.ferret_name,
            input.ferret_title,
            input.ferret_title_owner,
            input.preview,
            input.latest,
            input.first_at,
            input.last_at,
            input.turns,
            input.turns_at_least,
            input.model,
            hay,
            input.written ?? 0,
          ],
        );
      }
    });
  }

  // ─── refresh ──────────────────────────────────────────────────────────────────────────────────────────────────

  /** The scoped update in flight (the title sweep's): a listing never joins it, it is not a listing's update. */
  #scoped: Promise<void> | undefined;

  /** Starts an update unless one is running; resolves when it ends (never rejects). It waits for a scoped update in flight, never joins it. */
  refresh(): Promise<void> {
    if (this.#running !== undefined) return this.#running;
    const run = (this.#scoped ?? Promise.resolve())
      .then(async () => await this.#refreshNow())
      .catch((error: unknown) => {
        this.needs.warn?.(
          `The conversation index could not be updated: ${error instanceof Error ? error.message : String(error)}`,
        );
      })
      .finally(() => {
        this.#running = undefined;
        this.#lastDoneMs = this.needs.nowMs();
      });
    this.#running = run;
    return run;
  }

  /**
   * Looks again at ONLY the given conversations (`"<harness>:<conversation id>"`), for the title sweep: only the trees of those
   * harnesses are listed, only the files named after those conversations are read, nothing else is added, dropped or judged,
   * and the index is not marked fresh or built (a listing still does its own full update). It never joins or reuses an update
   * in flight (a full listing's included): it waits for it to end, then does its own scoped look, so its answer is about the
   * conversations it was asked about and nothing else. Never rejects.
   */
  refreshConversations(only: ReadonlySet<string>): Promise<void> {
    const after = Promise.all([this.#running, this.#scoped]);
    const run: Promise<void> = after
      .then(async () => await this.#refreshNow(only))
      .catch((error: unknown) => {
        this.needs.warn?.(
          `The conversation index could not be updated: ${error instanceof Error ? error.message : String(error)}`,
        );
      })
      .finally(() => {
        if (this.#scoped === run) this.#scoped = undefined;
      });
    this.#scoped = run;
    return run;
  }

  /**
   * What a listing does first. A built index that is older than {@link INDEX_FRESH_MS} is refreshed and waited for, up to
   * {@link INDEX_WAIT_MS}; an index never built is never waited for. Resolves with whether the answer will be partial
   * (an update is still running).
   */
  async ready(): Promise<{ readonly indexing: boolean }> {
    const stale = this.#lastDoneMs === undefined || this.needs.nowMs() - this.#lastDoneMs >= INDEX_FRESH_MS;
    if (stale || this.#running !== undefined) {
      const run = this.refresh();
      if (this.built) {
        const sleep = this.needs.sleep;
        await (sleep === undefined ? run : Promise.race([run, sleep(INDEX_WAIT_MS)]));
      }
    }
    return { indexing: this.#running !== undefined };
  }

  /** @param only when given, a SCOPED update (see {@link refreshConversations}); absent, the whole index. */
  async #refreshNow(only?: ReadonlySet<string>): Promise<void> {
    const db = this.#open();
    const everySource = await this.needs.sources();
    const wanted = only === undefined ? undefined : new Set([...only].map(key => key.slice(0, key.indexOf(':'))));
    const sources = wanted === undefined ? everySource : everySource.filter(source => wanted.has(source.harness));
    this.#sources = new Map([
      ...(only === undefined ? [] : this.#sources),
      ...sources.map(source => [sourceKeyOf(source), source] as const),
    ]);
    const present = new Set(this.#sources.keys());
    const harnesses = new Set(sources.map(source => source.harness));

    // A source that is no longer there (a ferret deleted, a home that became a link) takes its rows with it. Only a harness
    // that answered at all is judged: one that is off hides its history, it does not empty it.
    for (const stale of only !== undefined
      ? []
      : db.query<{ harness: string; kind: string; label: string }>('SELECT DISTINCT harness, kind, label FROM conv')) {
      if (harnesses.has(stale.harness) && !present.has(sourceKeyOf(stale))) {
        this.#markChanged();
        db.run('DELETE FROM conv WHERE harness = ? AND kind = ? AND label = ?', [
          stale.harness,
          stale.kind,
          stale.label,
        ]);
      }
    }

    // Codex's thread names first, so a row described below already carries its name — and so the row a delta is folded into
    // (`Work.old`, read next) already holds today's name instead of reverting it.
    for (const source of sources) await this.#codexNames(source, only);

    const work: Work[] = [];
    // Every tree is walked at once: the walk waits on the disk, and each tree is a different part of it.
    const walked = await Promise.all(sources.map(async source => ({ source, listed: await this.#walk(source) })));
    for (const { source, listed } of walked) {
      const existing = new Map<string, Stamp>();
      for (const row of db.query<Stamp>(
        'SELECT path, size, mtime_ms FROM conv WHERE harness = ? AND kind = ? AND label = ?',
        [source.harness, source.kind, source.label],
      ))
        existing.set(row.path, row);
      const seen = new Set<string>();
      for (const found of listed) {
        seen.add(found.path);
        // A scoped update reads only the files of the conversations it was asked about.
        if (only !== undefined && !only.has(`${source.harness}:${found.nameId}`)) continue;
        const old = existing.get(found.path);
        if (old !== undefined && old.size === found.size && old.mtime_ms === found.mtimeMs) continue;
        work.push({
          source,
          found,
          old:
            old === undefined
              ? undefined
              : db.query<Row>('SELECT * FROM conv WHERE harness = ? AND kind = ? AND label = ? AND path = ?', [
                  source.harness,
                  source.kind,
                  source.label,
                  found.path,
                ])[0],
        });
      }
      for (const [path] of existing)
        if (only === undefined && !seen.has(path)) {
          this.#markChanged();
          db.run('DELETE FROM conv WHERE harness = ? AND kind = ? AND label = ? AND path = ?', [
            source.harness,
            source.kind,
            source.label,
            path,
          ]);
        }
    }
    // Newest first, so a listing during a cold build shows the conversations people are most likely to want.
    work.sort((a, b) => b.found.mtimeMs - a.found.mtimeMs);
    await this.#run(work);
    await this.#applyFerretNames(only);
    this.#settleWinners();
    if (only === undefined) db.run("INSERT OR REPLACE INTO meta (k, v) VALUES ('built', '1')");
    await this.#fillSearch();
  }

  /**
   * Fills the search table from the rows held, {@link SEARCH_FILL_ROWS} at a time with the loop given back between slices, so
   * the one-time build on an index that predates it is never one block. A slice and its progress are one transaction. A row
   * written after the fill began is already in by the trigger; `OR REPLACE` covers a rowid reused inside the range.
   */
  async #fillSearch(): Promise<void> {
    const db = this.#open();
    if (!this.#searchTable) return;
    for (let fill = this.#fill; fill !== undefined; fill = this.#fill) {
      const upto = db.query<{ n: number | null }>(
        'SELECT max(rowid) AS n FROM (SELECT rowid FROM conv WHERE rowid > ? AND rowid <= ? ORDER BY rowid LIMIT ?)',
        [fill.next, fill.end, SEARCH_FILL_ROWS],
      )[0]?.n;
      db.transaction(() => {
        if (upto === null || upto === undefined) {
          db.run("DELETE FROM meta WHERE k IN ('fill_next', 'fill_end')");
          return;
        }
        db.run(
          'INSERT OR REPLACE INTO conv_fts (rowid, hay) SELECT rowid, hay FROM conv WHERE rowid > ? AND rowid <= ?',
          [fill.next, upto],
        );
        db.run("INSERT OR REPLACE INTO meta (k, v) VALUES ('fill_next', ?)", [String(upto)]);
      });
      this.#fill = upto === null || upto === undefined ? undefined : { next: upto, end: fill.end };
      await this.needs.yieldToLoop?.();
    }
  }

  /** Every transcript file of one tree, from directory listings alone: no file is opened. */
  async #walk(source: IndexSource): Promise<readonly Found[]> {
    const found: Found[] = [];
    const { files } = source;
    // The index lists a tree through the parser it is read with; a parser with no walker lists nothing.
    const claudeLayout = byHarnessFamily(source.parser, {
      claude: () => true,
      codex: () => false,
      unknown: () => undefined,
    });
    if (claudeLayout === undefined) return found;
    if (claudeLayout) {
      const projects = (await files.entries('projects')).filter(project => project.kind === 'directory');
      await inParallel(projects, WALK_CONCURRENCY, async project => {
        for (const entry of await files.entries(`projects/${project.name}`)) {
          if (entry.kind !== 'file' || !entry.name.endsWith('.jsonl')) continue;
          found.push({
            path: `projects/${project.name}/${entry.name}`,
            size: entry.size,
            mtimeMs: entry.modifiedMs,
            nameId: entry.name.slice(0, -'.jsonl'.length),
          });
        }
      });
      return found;
    }
    // Level by level, the folders of one level listed together.
    let level: readonly string[] = ['sessions'];
    for (let depth = 0; level.length > 0; depth += 1) {
      const next: string[] = [];
      await inParallel(level, WALK_CONCURRENCY, async directory => {
        for (const entry of await files.entries(directory)) {
          const path = `${directory}/${entry.name}`;
          if (entry.kind === 'directory') {
            if (depth < CODEX_MAX_DEPTH) next.push(path);
          } else if (entry.kind === 'file' && entry.name.startsWith('rollout-') && entry.name.endsWith('.jsonl')) {
            const id = ROLLOUT_ID.exec(entry.name)?.[1];
            if (id !== undefined) found.push({ path, size: entry.size, mtimeMs: entry.modifiedMs, nameId: id });
          }
        }
      });
      level = next;
    }
    return found;
  }

  async #run(work: readonly Work[]): Promise<void> {
    let next = 0;
    const pending: RowInput[] = [];
    const flush = async (): Promise<void> => this.#write(await this.#titled(pending.splice(0)));
    const worker = async (): Promise<void> => {
      for (let index = next++; index < work.length; index = next++) {
        const item = work[index] as Work;
        const row = await this.#describe(item).catch((error: unknown): RowInput | undefined => {
          this.needs.warn?.(
            `A transcript could not be indexed: ${error instanceof Error ? error.message : String(error)}`,
          );
          return undefined;
        });
        if (row !== undefined) pending.push(row);
        if (pending.length >= BATCH_ROWS) await flush();
        await this.needs.yieldToLoop?.();
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, work.length) }, worker));
    await flush();
  }

  /** One read of the vault's values for the whole batch. */
  async #scrub<T>(work: (scrub: ScrubText) => T): Promise<T> {
    return this.needs.scrubbing === undefined ? work(NO_VALUES) : await this.needs.scrubbing(work);
  }

  /**
   * The rows of a batch with their `file_title` made: every title is scrubbed before it is stored (the vault's values masked,
   * credential-shaped words dropped), in ONE read for the batch. A scrub that fails fails the batch: nothing is written, and the
   * files are read again by the next update.
   */
  async #titled(rows: readonly RowInput[]): Promise<readonly RowInput[]> {
    if (!rows.some(row => row.titleParts !== undefined || row.fresh === true)) return rows;
    return await this.#scrub(scrub =>
      rows.map(row => {
        const { titleParts, fresh, ...rest } = row;
        return {
          ...rest,
          ...(titleParts === undefined ? {} : { file_title: fileTitle(titleParts, scrub) }),
          ...(fresh === true ? shownRow(rest, scrub) : {}),
        };
      }),
    );
  }

  // ─── describing one file ──────────────────────────────────────────────────────────────────────────────────────

  async #describe({ source, found, old }: Work): Promise<RowInput | undefined> {
    const base = { harness: source.harness, kind: source.kind, label: source.label, path: found.path };
    // Grew with the same beginning: only what was appended is read.
    if (
      old !== undefined &&
      old.ok === 1 &&
      old.size !== STALE_SIZE &&
      old.scanned > 0 &&
      found.size > old.size &&
      found.size - old.scanned <= DELTA_READ_MAX_BYTES
    ) {
      const delta = await this.#delta(source, found, old);
      if (delta !== undefined) return delta;
    }
    // Narrow tail first; the full tail only when the narrow one holds no message the owner said; a wide head only when
    // the head holds none (a first record carrying a large paste).
    // Claude's end almost always holds a message the owner said; Codex's rarely does (its rollouts are mostly tool and
    // token records), so it reads its full end at once instead of reading twice.
    let read = await this.#bounded(
      source.files,
      found.path,
      found.size,
      HEAD_READ_BYTES,
      byHarnessFamily(source.parser, {
        claude: () => TAIL_NARROW_BYTES,
        codex: () => TAIL_READ_BYTES,
        unknown: () => TAIL_READ_BYTES,
      }),
    );
    if (read === undefined) return undefined;
    let result = await this.#describeText(source, found, read);
    if (result !== undefined && read.partial && !result.tailSpoke) {
      const fuller = await this.#bounded(source.files, found.path, found.size, HEAD_READ_BYTES, TAIL_READ_BYTES);
      if (fuller !== undefined) {
        read = fuller;
        result = await this.#describeText(source, found, fuller);
      }
    }
    // A head holding no message at all (as opposed to messages that say nothing: a hand-off pointer, a reminder) was cut
    // through a large first record, so look once at the first 4 MiB. A conversation that is only pointers stays unlisted.
    if (result === undefined && read.partial && read.headOwner === false) {
      const wide = await this.#bounded(source.files, found.path, found.size, HEAD_WIDE_READ_BYTES, TAIL_READ_BYTES);
      if (wide !== undefined) {
        read = wide;
        result = await this.#describeText(source, found, wide);
      }
    }
    // A row waiting on the title rule replaces its cached title ONLY from a COMPLETE scan (`#scanComplete`), whichever way the
    // file was read: the names of one read of the whole file (`#wholeNames`) when what was read left the middle out, or the whole
    // read itself (a file small enough, or a widened tail, that was taken whole).
    const stale = old?.size === STALE_SIZE;
    const scanned = stale && (result !== undefined || old.ok === 1);
    const whole = scanned && read.partial ? await this.#wholeNames(source, found) : undefined;
    const incomplete =
      scanned && !(read.partial ? whole !== undefined : await this.#scanComplete(source, found, read.wholeBytes));
    // The scan was not complete: the cached row stands untouched and keeps waiting, so the next refresh scans the file again.
    if (incomplete && result === undefined) return undefined;
    if (whole !== undefined) result = await this.#describeText(source, found, read, whole);
    const used = read;
    const common = {
      ...base,
      size: incomplete ? STALE_SIZE : found.size,
      mtime_ms: incomplete ? -1 : found.mtimeMs,
      scanned: incomplete ? 0 : used.scanned,
      head_sha: used.headSha,
      ferret_id: old?.ferret_id ?? null,
      ferret_name: old?.ferret_name ?? null,
      ferret_title: old?.ferret_title ?? null,
      ferret_title_owner: old?.ferret_title_owner ?? 0,
      index_title: this.#indexTitle(source, result?.row.id ?? found.nameId),
    };
    if (result === undefined)
      // Describes no conversation (no message the owner said, or no folder): remembered so an unchanged file is not read again,
      // and counted as one the listing could not read.
      return {
        ...common,
        id: found.nameId,
        ok: 0,
        project: '',
        file_title: null,
        preview: '',
        latest: null,
        first_at: 0,
        last_at: found.mtimeMs,
        turns: 0,
        turns_at_least: 0,
        model: null,
      };
    const kept = incomplete ? (old?.file_title ?? undefined) : undefined;
    return {
      ...common,
      id: result.row.id,
      ok: 1,
      project: result.row.project,
      fresh: true as const,
      // What the title is made from, scrubbed with its batch (`#titled`). A conversation that is only hand-off pointers has no
      // first message of its own: its ferret's title stands.
      ...(kept === undefined
        ? {
            file_title: null,
            titleParts: { name: result.row.name, nameBy: result.row.nameBy, firstMessage: result.row.brief },
          }
        : { file_title: kept }),
      preview: result.row.preview,
      latest: result.row.latest ?? null,
      first_at: result.firstAt ?? Date.parse(result.row.lastActivityAt),
      last_at: Date.parse(result.row.lastActivityAt),
      turns: result.row.turns,
      turns_at_least: result.row.turnsAtLeast === true ? 1 : 0,
      model: result.row.model ?? null,
      written: result.written ? 1 : 0,
    };
  }

  /**
   * The names of a transcript read WHOLE, for a row waiting on the title rule (`STALE_SIZE`): the latest /rename and the latest
   * generated title anywhere in the file, which the two ends of a long one may not hold. Read in runs, each cut to whole records;
   * only the name records are parsed, so the file is never held. `undefined` when the scan is not complete: a run cannot be read,
   * the file ends before the size the scan began with, or its size or time is no longer the one it began with.
   */
  async #wholeNames(source: IndexSource, found: Found): Promise<TranscriptNames | undefined> {
    let chosen: string | undefined;
    let generated: string | undefined;
    let carry: Uint8Array = new Uint8Array(0);
    let offset = 0;
    while (offset < found.size) {
      const run = await source.files.read(
        found.path,
        offset,
        Math.min(found.size - offset, HARNESS_HISTORY_READ_MAX_BYTES),
      );
      // An early end (nothing left to read short of the size the scan began with) is not a whole read.
      if (run === undefined || run.length === 0) return undefined;
      offset += run.length;
      const bytes = new Uint8Array(carry.length + run.length);
      bytes.set(carry);
      bytes.set(run, carry.length);
      const end = offset >= found.size ? bytes.length : lastRecordEnd(bytes);
      const names = transcriptNames(source.parser, decode(bytes.subarray(0, end)));
      chosen = names.chosen ?? chosen;
      generated = names.generated ?? generated;
      carry = bytes.slice(end);
    }
    if (!(await this.#scanComplete(source, found, offset))) return undefined;
    return { ...(chosen === undefined ? {} : { chosen }), ...(generated === undefined ? {} : { generated }) };
  }

  /**
   * THE guard every path that replaces a cached title goes through (a row waiting on `TITLE_RULE` clears only past it): a scan is
   * complete only when it read up to the size the walk saw (`readTo`: not an early end, not a failed read) AND the file still has
   * that size and modified time (it did not change while it was read). Anything else keeps the cached title and the row waiting.
   */
  async #scanComplete(source: IndexSource, found: Found, readTo: number): Promise<boolean> {
    if (readTo !== found.size) return false;
    const after = await Promise.resolve(source.files.stat(found.path)).catch(() => undefined);
    return after !== undefined && after.size === found.size && after.modifiedMs === found.mtimeMs;
  }

  /**
   * A file read from its two ends. `scanned` is where the next delta starts: just past the last complete record read.
   * `partial` says the middle was not read.
   */
  async #bounded(
    files: HarnessHistoryFiles,
    path: string,
    size: number,
    headMax: number,
    tailMax: number,
  ): Promise<Bounded | undefined> {
    const whole = size <= Math.min(headMax + tailMax, HARNESS_HISTORY_READ_MAX_BYTES);
    if (whole) {
      const bytes = await files.read(path, 0, size);
      if (bytes === undefined) return undefined;
      return {
        text: decode(bytes),
        headText: undefined,
        tailText: undefined,
        partial: false,
        wholeBytes: bytes.length,
        scanned: completeRecordsEnd(bytes),
        headSha: sha(bytes.subarray(0, Math.min(HASH_BYTES, bytes.length))),
      };
    }
    const tailStart = Math.max(size - tailMax, headMax);
    const [head, tail] = await Promise.all([
      files.read(path, 0, headMax),
      files.read(path, tailStart, size - tailStart),
    ]);
    if (head === undefined || tail === undefined) return undefined;
    // Each end is cut to whole records: the head's last line and the tail's first are pieces of ones the read cut through.
    const headText = decode(head);
    const tailText = decode(tail);
    const start = tailText.indexOf('\n');
    const headCut = headText.slice(0, headText.lastIndexOf('\n') + 1);
    const tailCut = start < 0 ? '' : tailText.slice(start + 1);
    return {
      text: `${headCut}${tailCut}`,
      headText: headCut,
      tailText: tailCut,
      partial: true,
      wholeBytes: 0,
      scanned: tailStart + completeRecordsEnd(tail),
      headSha: sha(head.subarray(0, Math.min(HASH_BYTES, head.length))),
    };
  }

  async #describeText(
    source: IndexSource,
    found: Found,
    read: Bounded,
    names?: TranscriptNames,
  ): Promise<
    | {
        readonly row: DescribedConversation;
        readonly firstAt: number | undefined;
        readonly tailSpoke: boolean;
        readonly written: boolean;
      }
    | undefined
  > {
    const parser = this.needs.parsers[source.parser];
    if (parser === undefined) return undefined;
    // The two ends of a big file are parsed on their own, so it is known whether the end held anything the owner said.
    let events: readonly TranscriptEvent[];
    let tailSpoke = true;
    if (read.headText !== undefined && read.tailText !== undefined) {
      const head = (await parser.parse({ text: read.headText, source: found.path, endOfInput: true })).events;
      const tail = (await parser.parse({ text: read.tailText, source: found.path, endOfInput: true })).events;
      tailSpoke = spokenMessages(tail).length > 0;
      read.headOwner = head.some(isOwnerMessage);
      events = [...head, ...tail];
    } else {
      events = (await parser.parse({ text: read.text, source: found.path, endOfInput: true })).events;
    }
    const row = describeConversation(
      { harness: source.parser, nameId: found.nameId },
      read.text,
      events,
      found.mtimeMs,
      undefined,
      read.partial,
      true,
      names,
    );
    return row === undefined
      ? undefined
      : { row, firstAt: activity(events).first, tailSpoke, written: spokenMessages(events).length === 0 };
  }

  /** Folds what was appended since the last read into the row: latest message, last activity, turns, model. */
  async #delta(source: IndexSource, found: Found, old: Row): Promise<RowInput | undefined> {
    const head = await source.files.read(found.path, 0, Math.min(HASH_BYTES, old.size));
    if (head === undefined || sha(head) !== old.head_sha) return undefined;
    const bytes = await source.files.read(found.path, old.scanned, found.size - old.scanned);
    if (bytes === undefined) return undefined;
    const complete = completeRecordsEnd(bytes);
    const text = decode(bytes.subarray(0, complete));
    // A rename (or a new generated title) changes the name, and the name's wrapper rule needs the whole conversation: re-read.
    const names = transcriptNames(source.parser, text);
    if (names.chosen !== undefined || names.generated !== undefined) return undefined;
    const parser = this.needs.parsers[source.parser];
    if (parser === undefined) return undefined;
    const { events } = await parser.parse({ text, source: found.path, endOfInput: true });
    // As written (lines kept, not cut short): `#titled` masks the secrets in it, and only then makes it a line and cuts it.
    const spoken = old.written === 1 ? writtenSources(events) : spokenSources(events);
    const seen = activity(events);
    const latest = spoken.at(-1);
    return {
      harness: source.harness,
      kind: source.kind,
      label: source.label,
      path: found.path,
      id: old.id,
      size: found.size,
      mtime_ms: found.mtimeMs,
      scanned: old.scanned + complete,
      head_sha: old.head_sha,
      ok: 1,
      project: old.project,
      file_title: old.file_title,
      index_title: old.index_title,
      ferret_id: old.ferret_id,
      ferret_name: old.ferret_name,
      ferret_title: old.ferret_title,
      ferret_title_owner: old.ferret_title_owner,
      fresh: true as const,
      preview: old.preview,
      latest: latest === undefined ? old.latest : latest,
      first_at: old.first_at,
      last_at: seen.last === undefined ? Math.max(old.last_at, found.mtimeMs) : Math.max(old.last_at, seen.last),
      turns: old.turns + spoken.length,
      turns_at_least: old.turns_at_least,
      model: seen.model ?? old.model,
      written: old.written,
    };
  }

  // ─── names ────────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * Marks, for each conversation held in more than one place, the newest copy (`win`): the one a listing shows. Settled once
   * per update that changed anything, so a query reads a flag instead of comparing every row with its copies.
   */
  #settleWinners(): void {
    if (!this.#changed) return;
    const db = this.#open();
    db.transaction(() => {
      db.run(
        `UPDATE conv SET win = CASE WHEN ok = 1 AND NOT EXISTS (SELECT 1 FROM conv d WHERE d.harness = conv.harness AND d.id = conv.id
           AND d.ok = 1 AND d.rowid <> conv.rowid AND (d.last_at > conv.last_at OR (d.last_at = conv.last_at AND d.rowid < conv.rowid)))
           THEN 1 ELSE 0 END`,
      );
      db.run("DELETE FROM meta WHERE k = 'winners_dirty'");
    });
    this.#changed = false;
  }

  /** Codex's own name for each thread (its `session_index.jsonl`), which wins over the one a rollout recorded. */
  async #codexNames(source: IndexSource, only?: ReadonlySet<string>): Promise<void> {
    if (!byHarnessFamily(source.parser, { claude: () => false, codex: () => true, unknown: () => false })) return;
    const db = this.#open();
    const key = sourceKeyOf(source);
    const stat = await source.files.stat(CODEX_INDEX);
    const stamp = stat === undefined ? 'none' : `${stat.size}:${stat.modifiedMs}`;
    const marker = `names:${key}`;
    // A scoped update touches only the threads it was asked about: the names of every other thread are neither read into the
    // index, nor cleared from it, and the file is not marked as read (a full update still has to).
    const scoped =
      only === undefined
        ? undefined
        : new Set(
            [...only]
              .filter(item => item.startsWith(`${source.harness}:`))
              .map(item => item.slice(source.harness.length + 1)),
          );
    const inScope = (id: string): boolean => scoped === undefined || scoped.has(id);
    if (db.query<{ v: string }>('SELECT v FROM meta WHERE k = ?', [marker])[0]?.v === stamp) return;
    let names: ReadonlyMap<string, string> = new Map();
    if (stat !== undefined) {
      const bytes = await source.files.read(
        CODEX_INDEX,
        Math.max(0, stat.size - CODEX_INDEX_READ_MAX_BYTES),
        CODEX_INDEX_READ_MAX_BYTES,
      );
      if (bytes === undefined) return;
      const text = decode(bytes);
      const named = codexIndexNames(stat.size > CODEX_INDEX_READ_MAX_BYTES ? text.slice(text.indexOf('\n') + 1) : text);
      // Scrubbed before they are stored (a failing scrub leaves this stamp unrecorded, so the names are read again).
      names = new Map(
        await this.#scrub(scrub =>
          [...named].flatMap(([id, name]) => {
            if (!inScope(id)) return [];
            // A Codex manual name and its automatic title are the same record, so neither is known to be the owner's:
            // the credential cue applies (`transcriptNames` reads them as `generated` too).
            const title = cleanTitle(name, scrub, 'generated');
            return title === undefined ? [] : [[id, title] as const];
          }),
        ),
      );
    }
    const before = new Map(
      db
        .query<{ id: string; name: string }>('SELECT id, name FROM index_names WHERE source = ?', [key])
        .filter(row => inScope(row.id))
        .map(row => [row.id, row.name]),
    );
    const changed = new Set<string>();
    for (const [id, name] of names) if (before.get(id) !== name) changed.add(id);
    for (const id of before.keys()) if (!names.has(id)) changed.add(id);
    db.transaction(() => {
      if (scoped === undefined) db.run('DELETE FROM index_names WHERE source = ?', [key]);
      else for (const id of scoped) db.run('DELETE FROM index_names WHERE source = ? AND id = ?', [key, id]);
      for (const [id, name] of names)
        db.run('INSERT INTO index_names (source, id, name) VALUES (?, ?, ?)', [key, id, name]);
      if (scoped === undefined) db.run('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)', [marker, stamp]);
    });
    const rows: RowInput[] = [];
    for (const id of changed) {
      for (const row of db.query<Row>('SELECT * FROM conv WHERE harness = ? AND kind = ? AND label = ? AND id = ?', [
        source.harness,
        source.kind,
        source.label,
        id,
      ]))
        rows.push({
          ...row,
          index_title: names.get(id)?.slice(0, CONVERSATION_NAME_MAX) ?? null,
          title: undefined,
          hay: undefined,
        });
    }
    this.#write(rows);
  }

  /**
   * The ferret that runs each conversation, its name and its title today: a rename shows on the next listing. The title is
   * scrubbed here too (it may have been typed with a secret in it). A ferret whose title is not the owner's is then OFFERED the
   * conversation's own title, once per change (`adoptTitle`), so the drawer, the header and this list say the same words.
   *
   * A SCOPED update (`only`) looks at its own conversations alone: a conversation outside it is neither read from the snapshot,
   * cleared of its ferret, nor offered a title, whatever the snapshot says about it. A FULL update treats the snapshot (Ferrets'
   * registry, read in one go) as the truth: a conversation whose ferret is not in it has lost its ferret, and only then does its
   * row drop the ferret's name and title (an owner's title included: it belonged to a ferret that is no longer there). A snapshot
   * that could not be read changes nothing. That clearing runs ONLY from a snapshot known to be complete
   * ({@link ConversationIndexNeeds.rosterComplete}: Ferrets has loaded its records AND read every one): an empty registry that is
   * merely still loading, a load that failed, or one record left unread would otherwise look like "no such ferret" and clear a
   * name or an owner title that a ferret still owns. An incomplete snapshot still updates the ferrets it does list and still
   * offers titles; it just clears nothing. A scoped update selects only its own rows in SQL.
   */
  async #applyFerretNames(only?: ReadonlySet<string>): Promise<void> {
    const db = this.#open();
    const complete = await (this.needs.rosterComplete?.() ?? Promise.resolve(true)).catch(() => false);
    const all = await this.needs.ferretNames().catch((): FerretConversationNames | undefined => undefined);
    if (all === undefined) return;
    const names: FerretConversationNames =
      only === undefined ? all : new Map([...all].filter(([key]) => only.has(key)));
    const titles = await this.#scrub(
      scrub =>
        new Map(
          [...names].map(([key, ferret]) => [
            key,
            ferret.title === undefined
              ? null
              : (cleanTitle(ferret.title, scrub, ferret.titleSource === 'auto' ? 'generated' : 'owner') ?? null),
          ]),
        ),
    );
    const rows: RowInput[] = [];
    const wanted = new Set<string>();
    const offers = new Map<string, string>();
    for (const [key, ferret] of names) {
      const split = key.indexOf(':');
      const harness = key.slice(0, split);
      const id = key.slice(split + 1);
      const name = ferret.name.slice(0, CONVERSATION_NAME_MAX);
      const snapshotTitle = titles.get(key) ?? null;
      for (const row of db.query<Row>('SELECT * FROM conv WHERE harness = ? AND id = ? ORDER BY last_at DESC, rowid', [
        harness,
        id,
      ])) {
        wanted.add(`${row.harness}\u0000${row.kind}\u0000${row.label}\u0000${row.path}`);
        // A snapshot that is not whole may have lost this ferret's details (its title): a title the row already holds for the SAME
        // ferret is then kept, not cleared, when the snapshot offers none.
        const keep =
          !complete && snapshotTitle === null && row.ferret_id === ferret.ferret && row.ferret_title !== null;
        const title = keep ? row.ferret_title : snapshotTitle;
        const owner = keep ? row.ferret_title_owner : ferret.titleSource === 'auto' ? 0 : 1;
        if (
          row.ferret_id !== ferret.ferret ||
          row.ferret_name !== name ||
          row.ferret_title !== title ||
          row.ferret_title_owner !== (title === null ? 0 : owner)
        )
          rows.push({
            ...row,
            ferret_id: ferret.ferret,
            ferret_name: name,
            ferret_title: title,
            ferret_title_owner: title === null ? 0 : owner,
            title: undefined,
            hay: undefined,
          });
        const own = row.index_title ?? row.file_title;
        const ownerTitled = title !== null && owner === 1;
        if (!ownerTitled && own !== null && own !== title && !offers.has(ferret.ferret)) offers.set(ferret.ferret, own);
      }
    }
    // A scoped update selects only its own rows in SQL, so a conversation outside it is never read at all. An incomplete snapshot
    // clears nothing, so it selects nothing either.
    const linked = !complete
      ? []
      : only === undefined
        ? db.query<Row>('SELECT * FROM conv WHERE ferret_id IS NOT NULL')
        : [...only].flatMap(key => {
            const split = key.indexOf(':');
            return db.query<Row>('SELECT * FROM conv WHERE ferret_id IS NOT NULL AND harness = ? AND id = ?', [
              key.slice(0, split),
              key.slice(split + 1),
            ]);
          });
    for (const row of linked)
      if (!wanted.has(`${row.harness}\u0000${row.kind}\u0000${row.label}\u0000${row.path}`))
        rows.push({
          ...row,
          ferret_id: null,
          ferret_name: null,
          ferret_title: null,
          ferret_title_owner: 0,
          title: undefined,
          hay: undefined,
        });
    this.#write(rows);
    await this.#offerTitles(offers);
  }

  /** The ferret a title was last offered, and the title: a change is offered again, an unchanged title is not. */
  readonly #offered = new Map<string, string>();

  async #offerTitles(offers: ReadonlyMap<string, string>): Promise<void> {
    const adopt = this.needs.adoptTitle;
    if (adopt === undefined) return;
    for (const [ferret, title] of offers) {
      if (this.#offered.get(ferret) === title) continue;
      this.#offered.set(ferret, title);
      await adopt(ferret, title).catch((error: unknown) => {
        this.#offered.delete(ferret);
        this.needs.warn?.(
          `A conversation's title could not be offered to its ferret: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    }
  }

  // ─── query ────────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * The conversations a listing shows, newest first: every word in the search must appear, as a substring, in the ferret's
   * name, the conversation's title, its first or latest message, or its folder (the matcher the listing always used), and
   * the newest copy of a conversation among the allowed kinds is the one listed.
   */
  query(query: IndexQuery = {}): IndexAnswer {
    const db = this.#open();
    const kinds = query.kinds ?? [];
    const kindClause = (alias: string): string =>
      kinds.length === 0 ? '' : ` AND ${alias}.kind IN (${kinds.map(() => '?').join(', ')})`;
    const where: string[] = ['c.ok = 1'];
    const params: unknown[] = [];
    if (query.harness !== undefined) {
      where.push('c.harness = ?');
      params.push(query.harness);
    }
    if (query.sinceMs !== undefined && !Number.isNaN(query.sinceMs)) {
      where.push('c.last_at >= ?');
      params.push(query.sinceMs);
    }
    const words = query.words ?? [];
    const indexed =
      this.#searchTable && this.#fill === undefined ? words.filter(word => [...word].length >= TRIGRAM_MIN) : [];
    if (indexed.length > 0) {
      where.push('c.rowid IN (SELECT rowid FROM conv_fts WHERE conv_fts MATCH ?)');
      params.push(indexed.map(word => `"${word.replaceAll('"', '""')}"`).join(' AND '));
    }
    for (const word of words.filter(word => !indexed.includes(word))) {
      where.push('instr(c.hay, ?) > 0');
      params.push(word);
    }
    if (kinds.length > 0) {
      where.push(`c.kind IN (${kinds.map(() => '?').join(', ')})`);
      params.push(...kinds);
    }
    const winner = `NOT EXISTS (SELECT 1 FROM conv d WHERE d.harness = c.harness AND d.id = c.id AND d.ok = 1 AND d.rowid <> c.rowid${kindClause('d')}
      AND (d.last_at > c.last_at OR (d.last_at = c.last_at AND d.rowid < c.rowid)))`;
    // Across every kind the newest copy is a settled flag — unless rows were written since it was settled (a build or a
    // refresh in progress: a row just written has not been compared with its copies yet), when it is compared in the query
    // like among some kinds only.
    const filter = `FROM conv c WHERE ${where.join(' AND ')} AND ${kinds.length === 0 && !this.#changed ? 'c.win = 1' : winner}`;
    const filterParams = [...params, ...kinds];
    // The count is for the first page: a page after it is a seek, not another scan of every match.
    const matched =
      query.cursor === undefined
        ? (db.query<{ n: number }>(`SELECT count(*) AS n ${filter}`, filterParams)[0]?.n ?? 0)
        : undefined;
    const after = query.cursor === undefined ? undefined : readCursor(query.cursor);
    // One row more than the page tells whether another page follows.
    const limit = query.limit === undefined ? -1 : query.limit + 1;
    const found = db.query<Row & { also: number; rid: number }>(
      `SELECT c.*, c.rowid AS rid, EXISTS (SELECT 1 FROM conv e WHERE e.harness = c.harness AND e.id = c.id AND e.kind = 'computer' AND e.ok = 1
         AND e.rowid <> c.rowid) AS also ${filter}${after === undefined ? '' : ' AND (c.last_at < ? OR (c.last_at = ? AND c.rowid > ?))'}
         ORDER BY c.last_at DESC, c.rowid LIMIT ?`,
      [...filterParams, ...(after === undefined ? [] : [after.lastAt, after.lastAt, after.rid]), limit],
    );
    const rows = query.limit === undefined ? found : found.slice(0, query.limit);
    const last = rows.at(-1);
    const next = last !== undefined && found.length > rows.length ? cursorOf(last) : undefined;
    const skippedBy: Record<string, number> = {};
    for (const { harness: skippedHarness, n } of db.query<{ harness: string; n: number }>(
      `SELECT c.harness AS harness, count(*) AS n FROM conv c WHERE c.ok = 0${query.harness === undefined ? '' : ' AND c.harness = ?'}${kinds.length === 0 ? '' : ` AND c.kind IN (${kinds.map(() => '?').join(', ')})`} GROUP BY c.harness ORDER BY c.harness`,
      [...(query.harness === undefined ? [] : [query.harness]), ...kinds],
    ))
      skippedBy[skippedHarness] = n;
    const skipped = Object.values(skippedBy).reduce((sum, n) => sum + n, 0);
    return { conversations: rows.map(row => this.#wire(row)), matched, next, skipped, skippedBy };
  }

  /** One conversation, as listed (the newest copy), or `undefined`. */
  get(
    harness: string | undefined,
    id: string,
    kinds?: readonly HarnessHistoryKind[],
    selected?: ConversationSource,
  ): IndexedConversation | undefined {
    const db = this.#open();
    const kindSql =
      kinds === undefined || kinds.length === 0 ? '' : ` AND c.kind IN (${kinds.map(() => '?').join(', ')})`;
    const rows = db.query<Row & { also: number }>(
      `SELECT c.*, EXISTS (SELECT 1 FROM conv e WHERE e.harness = c.harness AND e.id = c.id AND e.kind = 'computer' AND e.ok = 1
         AND e.rowid <> c.rowid) AS also FROM conv c WHERE c.id = ? AND c.ok = 1${harness === undefined ? '' : ' AND c.harness = ?'}${kindSql}
         ORDER BY c.last_at DESC, c.rowid${selected === undefined ? ' LIMIT 1' : ''}`,
      [id, ...(harness === undefined ? [] : [harness]), ...(kinds ?? [])],
    );
    const row =
      selected === undefined
        ? rows[0]
        : rows.find(row => row.kind === selected.kind && this.#source(row).row === selected.row);
    return row === undefined ? undefined : this.#wire(row);
  }

  #source(row: Row): ConversationSource {
    return {
      kind: row.kind,
      row: createHash('sha256')
        .update(
          JSON.stringify([
            row.harness,
            row.kind,
            row.label,
            row.path,
            row.id,
            row.size,
            row.mtime_ms,
            row.head_sha,
            row.last_at,
          ]),
        )
        .digest('hex'),
    };
  }

  /** The tree a listed conversation's file is in, for the one fresh read of a preview. */
  sourceOf(conversation: Pick<IndexedConversation, 'harness' | 'kind' | 'label'>): IndexSource | undefined {
    return this.#sources.get(sourceKeyOf(conversation));
  }

  #wire(row: Row & { also: number }): IndexedConversation {
    const title = row.title ?? undefined;
    const ferretName = row.ferret_name === null || row.ferret_name === '' ? undefined : row.ferret_name;
    // The title alone: no callsign leads it and no opening message labels it. A conversation with no title (nothing readable in
    // its first message, or only hand-off pointers) goes by the folder it works in, else its opening words.
    // Never empty: a row whose words were all masked still has a name (the wire refuses an empty one, and one bad row would
    // fail the whole listing).
    const name = truncateText(title ?? untitledName(row), CONVERSATION_NAME_MAX).trim() || UNTITLED_NAME;
    // The parser a row is read with is its harness's family; a harness with no family keeps its own key, which no parser answers to.
    const parser: TranscriptHarness = recordedHarnessOf(row.harness);
    return {
      harness: row.harness,
      kind: row.kind,
      label: row.label,
      path: row.path,
      parser,
      row: {
        id: row.id,
        harness: row.harness,
        project: row.project,
        name,
        ...(title === undefined ? {} : { title }),
        ...(row.ferret_id === null ? {} : { ferret: row.ferret_id as FerretId }),
        ...(ferretName === undefined ? {} : { ferretName }),
        preview: row.preview,
        ...(row.latest === null ? {} : { latest: row.latest }),
        lastActivityAt: new Date(row.last_at).toISOString() as Instant,
        turns: row.turns,
        ...(row.turns_at_least === 1 ? { turnsAtLeast: true as const } : {}),
        ...(row.model === null ? {} : { model: row.model }),
        keptIn: row.kind === 'computer' ? 'computer' : 'ferretry',
        source: this.#source(row),
        ...(row.also === 1 && row.kind !== 'computer' ? { alsoOnComputer: true as const } : {}),
      },
    };
  }

  #indexTitle(source: IndexSource, id: string): string | null {
    return (
      this.#open()
        .query<{ name: string }>('SELECT name FROM index_names WHERE source = ? AND id = ?', [
          sourceKeyOf(source),
          id,
        ])[0]
        ?.name?.slice(0, CONVERSATION_NAME_MAX) ?? null
    );
  }
}

interface Bounded {
  /** Set when the beginning was parsed: whether it held any message of the owner's at all (see the wide look in `#describe`). */
  headOwner?: boolean;
  readonly text: string;
  /** The two ends, each cut to whole records, when the middle was not read. */
  readonly headText: string | undefined;
  readonly tailText: string | undefined;
  readonly partial: boolean;
  /** How many bytes of the file the read returned from its start, when it took the whole file (`partial` false); else 0. */
  readonly wholeBytes: number;
  readonly scanned: number;
  readonly headSha: string;
}
