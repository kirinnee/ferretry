/**
 * The Tail log's writer (FT-6). Records are collected and written in ONE transaction: at 64 records, 1 MiB or 100 ms,
 * whichever comes first (S4, M: off, the same load costs 63x the transactions, 5x the disk writes and 2x the CPU). A
 * transaction holds the records, the new head of each ferret in it and the batch's receipt (the store's own `requests`
 * row), so a kill leaves the whole batch or none of it, and a head never names a record that is not there.
 *
 * The SQLite work runs on the database's own worker thread (`openWorkerDb`): this module only builds the statements and
 * posts them, so a flush that takes 25 ms p99 / 110 ms at worst (S4, M) never stalls the main loop. There is NO per-ferret
 * state here: the next version of a ferret is read inside the transaction from its head row, so nothing is loaded at open
 * and a host that restarts rebuilds nothing before it can write (S4: the lazy hot window is what makes 300 tails restart
 * in 0.10 s instead of 2.6 s; the window itself, if one is kept, belongs to the reader of FT-7b).
 */
import { isDeepStrictEqual } from 'node:util';
import type { Clock } from '@ferretry/kernel/contract';
import {
  type DbFailure,
  type DbResult,
  type Mutation,
  type MutationAnswer,
  type Statement,
  type WorkerDb,
  SELF_CALLER,
  requestDigest,
} from '@ferretry/kernel/worker-db';
import { type Result, err, milliseconds, ok } from '@ferretry/std';
import {
  RecordSentSchema,
  type FerretId,
  type RecordSent,
  type RecordSourceKind,
  type TailRecordKind,
  type TailVersion,
} from '../../../contract/index.ts';
import { MAX_BODY_BYTES, TAIL_LOG_FORMAT, bodyBytes } from './schema.ts';

/** When a batch is written: the first of these reached. */
export interface BatchLimits {
  readonly events: number;
  readonly bytes: number;
  readonly delayMs: number;
}
export const BATCH_LIMITS: BatchLimits = { events: 64, bytes: 1024 * 1024, delayMs: 100 };

/**
 * Tries a write that timed out or found the worker busy gets again, with the SAME request id (the receipt makes a repeat
 * safe). A conflicting receipt (same ids, changed offsets or sizes) is resolved from the durable log. Only insertions
 * not yet acknowledged by a checkpoint can recover their proof in any batch; the original body/proof stays immutable. Changed content
 * is reported to the runtime for a gap. Unseen suffix batches still append in order.
 */
const RETRIES = 2;
const RETRY_WAIT_MS = 50;

/** One record to log. */
export interface TailEntry {
  readonly ferret: FerretId;
  /** Stable per record; a second entry with the same id for a ferret is stored once. */
  readonly recordId: string;
  readonly kind: TailRecordKind;
  /** The record as UTF-8 JSON text, at most `MAX_BODY_BYTES`. */
  readonly body: string;
  readonly atMs: number;
  /** Where in the source this record ENDS: a restarted reader resumes from the newest row's (see `resume` in reader.ts). */
  readonly sourceOffset: number;
  /** Where this record's own line sits in its transcript (the file's identity, or none, and where the line STARTS): what a search hit or a fork names. */
  readonly place?: { readonly identity?: string; readonly start: number };
  /** This record starts a new epoch (the tail was rebuilt): its version is `{ epoch + 1, 1 }`. */
  readonly newEpoch?: true;
  /** The ferret's registers and the translator's cursors as JSON text, saved with this batch; the newest given in a batch wins. */
  readonly view?: { readonly registers?: string; readonly cursors?: string };
}

/** Any batch can recover an unfinished record's proof. Acknowledged insertions remain duplicates. */
export interface TailAppended {
  readonly outcome: 'appended' | 'duplicate' | 'replayed';
  /** Current committed head, also on receipt replay/conflict. */
  readonly head: TailVersion;
  /** The ORIGINAL durable send proof of an unfinished record, regardless of this append's batch. */
  readonly sent?: RecordSent;
  /** This stable id kept its immutable body instead of the offered changed content. The runtime must announce a gap. */
  readonly changed?: true;
}

/** Only accepted after every row of an input is durable. Source offsets are transcript bytes; other units live in cursors. */
export interface TailCheckpoint {
  readonly ferret: FerretId;
  readonly sourceOffset: number;
  readonly registers: string;
  readonly cursors: string;
  readonly records: readonly {
    readonly recordId: string;
    readonly seenVia?: readonly RecordSourceKind[];
    /** The durable proof this checkpoint commits to notifying. Omission must preserve an owed proof. */
    readonly sent?: RecordSent;
  }[];
}

/**
 * Why an append failed. Every `DbFailure` is a failure of the store or of the request, and a later try may succeed. `unstorable`
 * is the entry's OWN: building or committing a batch THROWS for this entry alone, even written by itself, so no retry can help and
 * its neighbours are stored without it.
 */
export type TailLogFailure = DbFailure | { readonly kind: 'unstorable'; readonly message: string };
export type TailAppendResult = Result<TailAppended, TailLogFailure>;

export interface TailLogWriter {
  /** Reads the current head, including a write whose reply failed. A failed read fences the next ingest. */
  head(ferret: FerretId): Promise<DbResult<TailVersion | undefined>>;
  /** Repairs one historical log atomically before attach; source reads then start from zero. */
  ensureFormat(ferret: FerretId): Promise<boolean>;
  /** Queues one entry; answers when its batch is committed (or failed: the whole batch fails together). */
  append(entry: TailEntry, group?: object): Promise<TailAppendResult>;
  /** Atomically saves contiguous source progress, registers and later sightings on existing rows. Adds no row. */
  checkpoint(checkpoint: TailCheckpoint): Promise<DbResult<void>>;
  /** Writes what is queued now and answers when it is done. */
  flush(): Promise<void>;
  /** Flushes, then refuses every later `append`. */
  stop(): Promise<void>;
}

export interface TailLogWriterDeps {
  readonly db: Pick<WorkerDb, 'mutate' | 'read'>;
  readonly clock: Pick<Clock, 'after' | 'sleep'>;
  readonly limits?: BatchLimits;
}

interface Pending {
  readonly entry: TailEntry;
  /** All rows of one ingest: after its first failed batch, no later batch may store its rows. */
  readonly group?: object;
  readonly settle: (result: TailAppendResult) => void;
}

const failed = (message: string): DbFailure => ({ kind: 'failed', message });

/** A new head row for a ferret seen for the first time; the epoch counts from 1 and the first record is version 1. */
const OPEN_VIEW = `INSERT OR IGNORE INTO tail_view (ferret, epoch, v, registers, cursors, bytes, format)
  VALUES (?, 1, 0, '{}', '{}', 0, ${TAIL_LOG_FORMAT})`;
// Only for a record that is NEW: a duplicate (same record id) must not open a spurious epoch.
const NEW_EPOCH = `UPDATE tail_view SET epoch = epoch + 1, v = 0 WHERE ferret = ?
  AND NOT EXISTS (SELECT 1 FROM tail_log WHERE ferret = ? AND record_id = ?)`;
// The version is chosen HERE, from the head, so a duplicate (ignored by the unique `record_id`) never leaves a hole.
const INSERT_RECORD = `INSERT INTO tail_log (ferret, epoch, v, record_id, kind, body, size, at, src_offset, src_identity, src_start)
  SELECT ferret, epoch, v + 1, ?, ?, ?, ?, ?, ?, ?, ? FROM tail_view WHERE ferret = ?
  ON CONFLICT (ferret, record_id) DO NOTHING`;
// The head moves only when the row above went in: its next version is there.
const ADVANCE = `UPDATE tail_view SET v = v + 1, bytes = bytes + ? WHERE ferret = ?
  AND EXISTS (SELECT 1 FROM tail_log WHERE ferret = ? AND epoch = tail_view.epoch AND v = tail_view.v + 1)`;
const SAVE_VIEW = `UPDATE tail_view SET registers = coalesce(?, registers), cursors = coalesce(?, cursors)
  WHERE ferret = ? RETURNING epoch, v`;

/** The union retains the first source order and leaves every other body field alone. */
const MERGED_BODY = `json_set(CAST(body AS TEXT), '$.seenVia', json((SELECT json_group_array(value) FROM
  (SELECT DISTINCT value FROM (SELECT value FROM json_each(CAST(body AS TEXT), '$.seenVia')
    UNION ALL SELECT value FROM json_each(?))))))`;

/**
 * A send-proof key as the digest sees it: its UTF-16 code units in hex. The schema accepts ANY string, a lone surrogate
 * included, and canonical JSON refuses one, so digesting the raw key would throw after the append had committed. This is
 * lossless (distinct keys stay distinct) and total; the key itself is never rewritten.
 */
const keyUnits = (key: string): string =>
  Array.from({ length: key.length }, (_, i) => key.charCodeAt(i).toString(16).padStart(4, '0')).join('');

/**
 * A key as the bytes SQLite holds for it: UTF-8, with a lone surrogate as its own three bytes (WTF-8), upper-case hex.
 * A bound text parameter would turn a lone surrogate into U+FFFD and no longer match the stored key, so the stored key
 * is compared as `hex(json_extract(...))` against this. Lossless: distinct keys give distinct bytes.
 */
const keyHex = (key: string): string => {
  const bytes: number[] = [];
  for (let i = 0; i < key.length; i++) {
    let unit = key.charCodeAt(i);
    const next = key.charCodeAt(i + 1);
    if (unit >= 0xd800 && unit <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
      unit = 0x10000 + ((unit - 0xd800) << 10) + (next - 0xdc00);
      i++;
    }
    if (unit < 0x80) bytes.push(unit);
    else if (unit < 0x800) bytes.push(0xc0 | (unit >> 6), 0x80 | (unit & 0x3f));
    else if (unit < 0x10000) bytes.push(0xe0 | (unit >> 12), 0x80 | ((unit >> 6) & 0x3f), 0x80 | (unit & 0x3f));
    else
      bytes.push(0xf0 | (unit >> 18), 0x80 | ((unit >> 12) & 0x3f), 0x80 | ((unit >> 6) & 0x3f), 0x80 | (unit & 0x3f));
  }
  return bytes.map(byte => byte.toString(16).toUpperCase().padStart(2, '0')).join('');
};

function checkpointOf(saved: TailCheckpoint): Mutation {
  const { ferret } = saved;
  const statements: Statement[] = [{ sql: OPEN_VIEW, params: [ferret] }];
  for (const record of saved.records) {
    statements.push({
      sql: `DELETE FROM tail_pending WHERE ferret = ? AND record_id = ? AND EXISTS (
        SELECT 1 FROM tail_log l WHERE l.ferret = tail_pending.ferret AND l.record_id = tail_pending.record_id
        AND (json_type(CAST(l.body AS TEXT), '$.sent') IS NULL
          OR (hex(json_extract(CAST(l.body AS TEXT), '$.sent.key')) = ?
            AND json_extract(CAST(l.body AS TEXT), '$.sent.via') = ?)))`,
      params: [
        ferret,
        record.recordId,
        record.sent === undefined ? null : keyHex(record.sent.key),
        record.sent?.via ?? null,
      ],
    });
    const params = [JSON.stringify(record.seenVia ?? []), ferret, record.recordId];
    statements.push({
      sql: `UPDATE tail_view SET bytes = bytes + coalesce((SELECT length(CAST(${MERGED_BODY} AS BLOB)) - size
        FROM tail_log WHERE ferret = ? AND record_id = ?), 0) WHERE ferret = ?`,
      params: [...params, ferret],
    });
    statements.push({
      sql: `UPDATE tail_log SET body = CAST(${MERGED_BODY} AS BLOB), size = length(CAST(${MERGED_BODY} AS BLOB))
        WHERE ferret = ? AND record_id = ?`,
      params: [params[0], ...params],
    });
  }
  statements.push({
    sql: 'UPDATE tail_log SET src_offset = ? WHERE g = (SELECT max(g) FROM tail_log WHERE ferret = ?)',
    params: [saved.sourceOffset, ferret],
  });
  statements.push({ sql: SAVE_VIEW, params: [saved.registers, saved.cursors, ferret], returning: true });
  const digest = requestDigest({
    ...saved,
    records: saved.records.map(record => ({
      ...record,
      ...(record.sent === undefined ? {} : { sent: { ...record.sent, key: keyUnits(record.sent.key) } }),
    })),
  });
  return {
    request: {
      caller: SELF_CALLER,
      requestId: `tail-checkpoint-${TAIL_LOG_FORMAT}-${digest.slice(0, 32)}`,
      digest,
      result: '{}',
    },
    statements,
  };
}

/** A batch as one mutation, and where in its answer each entry's insert and each ferret's head are. */
export function batchOf(entries: readonly TailEntry[]): {
  readonly mutation: Mutation;
  readonly inserts: readonly number[];
  readonly heads: ReadonlyMap<string, number>;
} {
  const ids = entries.map(entry => [entry.ferret, entry.recordId]);
  const requestId = `tail-${TAIL_LOG_FORMAT}-${requestDigest(ids).slice(0, 32)}`;
  const statements: Statement[] = [];
  const inserts: number[] = [];
  const view = new Map<string, { registers?: string; cursors?: string }>();
  for (const { ferret } of entries)
    if (!view.has(ferret)) {
      view.set(ferret, {});
      statements.push({ sql: OPEN_VIEW, params: [ferret] });
    }
  for (const entry of entries) {
    const { ferret } = entry;
    if (entry.newEpoch === true) statements.push({ sql: NEW_EPOCH, params: [ferret, ferret, entry.recordId] });
    const size = bodyBytes(entry.body);
    inserts.push(statements.length);
    statements.push({
      sql: INSERT_RECORD,
      params: [
        entry.recordId,
        entry.kind,
        new TextEncoder().encode(entry.body),
        size,
        entry.atMs,
        entry.sourceOffset,
        entry.place?.identity ?? '',
        entry.place?.start ?? 0,
        ferret,
      ],
    });
    statements.push({
      sql: 'INSERT INTO tail_pending (ferret, record_id, batch) SELECT ?, ?, ? WHERE changes() = 1',
      params: [ferret, entry.recordId, requestId],
    });
    statements.push({ sql: ADVANCE, params: [size, ferret, ferret] });
    view.set(ferret, { ...view.get(ferret), ...entry.view });
  }
  const heads = new Map<string, number>();
  for (const [ferret, saved] of view) {
    heads.set(ferret, statements.length);
    statements.push({
      sql: SAVE_VIEW,
      params: [saved.registers ?? null, saved.cursors ?? null, ferret],
      returning: true,
    });
  }
  // The id names WHICH records, so the same batch sent again (its first answer was lost) is the same request and is
  // answered, not written twice; a batch cut differently after a restart is another request and its repeats are ignored.
  const mutation: Mutation = {
    request: {
      caller: SELF_CALLER,
      requestId,
      digest: requestDigest(
        entries.map(entry => [entry.ferret, entry.recordId, entry.sourceOffset, bodyBytes(entry.body)]),
      ),
      result: JSON.stringify({ records: entries.length }),
    },
    statements,
  };
  return { mutation, inserts, heads };
}

const headOf = (answer: MutationAnswer, at: number | undefined): TailVersion | undefined => {
  const row =
    at === undefined ? undefined : (answer.statements[at]?.rows?.[0] as { epoch: number; v: number } | undefined);
  return row === undefined ? undefined : { epoch: row.epoch, seq: row.v };
};

/**
 * The store's answer, or a failure when it throws or rejects (a worker that is gone, a closed handle): the batch then fails, its
 * ingest is fenced and retried, and nothing is ever replaced by a gap because the store had a hiccup.
 */
const answered = async <T>(ask: () => Promise<DbResult<T>>): Promise<DbResult<T>> => {
  try {
    return await ask();
  } catch {
    return err(failed('the store gave no answer'));
  }
};

export function createTailLogWriter(given: TailLogWriterDeps): TailLogWriter {
  const deps: TailLogWriterDeps = {
    ...given,
    db: {
      read: <Row>(sql: string, params?: readonly unknown[]) => answered(() => given.db.read<Row>(sql, params)),
      mutate: (mutation: Mutation) => answered(() => given.db.mutate(mutation)),
    },
  };
  const limits = deps.limits ?? BATCH_LIMITS;
  let queue: Pending[] = [];
  let queued = 0;
  let timer: (() => void) | undefined;
  let stopped = false;
  // One batch in flight at a time: the worker answers in order anyway, and a later batch never overtakes an earlier one.
  let writing: Promise<void> = Promise.resolve();
  const failures = new WeakMap<object, DbFailure>();

  const mutate = async (mutation: Mutation): Promise<DbResult<MutationAnswer>> => {
    let result = await deps.db.mutate(mutation);
    for (
      let tried = 0;
      tried < RETRIES && !result.ok && (result.error.kind === 'timeout' || result.error.kind === 'busy');
      tried += 1
    ) {
      await deps.clock.sleep(milliseconds(RETRY_WAIT_MS * (tried + 1)));
      result = await deps.db.mutate(mutation);
    }
    return result;
  };

  const readHead = async (ferret: FerretId): Promise<DbResult<TailVersion | undefined>> => {
    const read = await deps.db.read<{ epoch: number; v: number }>(
      'SELECT epoch, v FROM tail_view WHERE ferret = ? LIMIT 1',
      [ferret],
    );
    if (!read.ok) return read;
    const row = read.value[0];
    if (row === undefined) return ok(undefined);
    if (!Number.isSafeInteger(row.epoch) || !Number.isSafeInteger(row.v)) return err(failed('the log head is invalid'));
    return ok({ epoch: row.epoch, seq: row.v });
  };

  const recoverEntry = async (
    entry: TailEntry,
    head: TailVersion,
    replay: boolean,
  ): Promise<DbResult<TailAppended>> => {
    const read = await deps.db.read<{ body: string; batch: string | null }>(
      'SELECT CAST(l.body AS TEXT) AS body, p.batch FROM tail_log l LEFT JOIN tail_pending p USING (ferret, record_id) WHERE l.ferret = ? AND l.record_id = ? LIMIT 1',
      [entry.ferret, entry.recordId],
    );
    if (!read.ok) return read;
    const row = read.value[0];
    if (row === undefined) return err(failed('the row could not be read after a replayed batch'));
    try {
      const original = JSON.parse(row.body) as { sent?: unknown; seenVia?: unknown };
      const offered = JSON.parse(entry.body) as { seenVia?: unknown };
      const sent = RecordSentSchema.safeParse(original.sent);
      const { seenVia: _originalVia, ...originalBody } = original;
      const { seenVia: _offeredVia, ...offeredBody } = offered;
      const changed = !isDeepStrictEqual(originalBody, offeredBody);
      // The pending mark belongs to the RECORD. A restart or a new suffix may cut a different physical batch.
      const unfinished = row.batch !== null;
      const recovers = unfinished && (replay || sent.success);
      return ok({
        outcome: recovers ? 'replayed' : 'duplicate',
        head,
        ...(unfinished && sent.success ? { sent: sent.data } : {}),
        ...(changed ? { changed: true as const } : {}),
      });
    } catch {
      return err(failed('the replayed row body is invalid'));
    }
  };

  /** The writers whose ingest has not already failed (a failed batch fences the rest of its ingest); the others are answered with it. */
  const live = (pendingBatch: readonly Pending[]): Pending[] =>
    pendingBatch.filter(pending => {
      const failure = pending.group === undefined ? undefined : failures.get(pending.group);
      if (failure === undefined) return true;
      pending.settle(err(failure));
      return false;
    });

  /** The pure building step: it throws only for entries that have no canonical form, never because of the store. */
  const build = (entries: readonly TailEntry[]): ReturnType<typeof batchOf> | undefined => {
    try {
      return batchOf(entries);
    } catch {
      return undefined;
    }
  };

  const commitBatch = async (batch: readonly Pending[], built: ReturnType<typeof batchOf>): Promise<void> => {
    const { mutation, inserts, heads } = built;
    const result = await mutate(mutation);
    const reject = (failure: DbFailure): void => {
      for (const pending of batch) {
        if (pending.group !== undefined && failure.kind !== 'conflict') failures.set(pending.group, failure);
        pending.settle(err(failure));
      }
    };
    // Resolve a conflicting receipt from the actual rows, not the submitted proof or a stale head.
    if (!result.ok && result.error.kind !== 'conflict') {
      reject(result.error);
      return;
    }
    const answer = result.ok ? result.value : undefined;
    const replay =
      answer === undefined ||
      answer.replayed ||
      batch.some(
        (pending, index) =>
          headOf(answer, heads.get(pending.entry.ferret)) === undefined ||
          answer.statements[inserts[index] ?? -1]?.changes === undefined,
      );
    const now = new Map<string, TailVersion>();
    if (replay) {
      for (const ferret of new Set(batch.map(pending => pending.entry.ferret))) {
        const read = await readHead(ferret);
        if (!read.ok || read.value === undefined) {
          reject(read.ok ? failed('the log head could not be read after a replayed batch') : read.error);
          return;
        }
        now.set(ferret, read.value);
      }
    }
    const outcomes: TailAppended[] = [];
    for (const [index, { entry }] of batch.entries()) {
      const head = now.get(entry.ferret) ?? (headOf(answer as MutationAnswer, heads.get(entry.ferret)) as TailVersion);
      const inserted = answer?.statements[inserts[index] as number]?.changes;
      if (!replay && inserted === 1) {
        outcomes.push({ outcome: 'appended', head });
        continue;
      }
      const recovered = await recoverEntry(entry, head, replay);
      if (!recovered.ok) {
        reject(recovered.error);
        return;
      }
      outcomes.push(recovered.value);
    }
    batch.forEach((pending, index) => {
      pending.settle(ok(outcomes[index] as TailAppended));
    });
  };

  /**
   * A batch holds rows of several ferrets, so an entry that cannot even be BUILT must not fail the rest: the batch is built again one
   * entry at a time, and only an entry whose own build throws is answered `unstorable` (it can never be stored; a retry cannot help).
   * That is the ONLY meaning of `unstorable`: the store throwing or not answering is a failure the caller retries (see `answered`).
   */
  const commit = async (pendingBatch: readonly Pending[]): Promise<void> => {
    const batch = live(pendingBatch);
    if (batch.length === 0) return;
    const built = build(batch.map(pending => pending.entry));
    if (built !== undefined) {
      await commitBatch(batch, built);
      return;
    }
    for (const pending of batch) {
      const [one] = live([pending]);
      if (one === undefined) continue;
      const single = build([one.entry]);
      if (single === undefined) one.settle(err({ kind: 'unstorable', message: 'this record cannot be stored' }));
      else await commitBatch([one], single);
    }
  };

  /**
   * One link of the write chain. The chain is a promise every later write waits on, so it must NEVER stay rejected: a throw in
   * one link (a payload that has no canonical form, a store that throws) would otherwise fail every later write of every ferret
   * on this host, for good. A throwing link answers its own callers with a failure and the chain goes on.
   */
  const link = (run: () => Promise<void>, onThrow: (failure: DbFailure) => void): Promise<void> => {
    writing = writing.then(async () => {
      try {
        await run();
      } catch {
        onThrow(failed('the write could not be made'));
      }
    });
    return writing;
  };

  const flushNow = (): Promise<void> => {
    timer?.();
    timer = undefined;
    const batch = queue;
    queue = [];
    queued = 0;
    if (batch.length === 0) return writing;
    return link(
      () => commit(batch),
      failure => {
        for (const pending of batch) {
          if (pending.group !== undefined) failures.set(pending.group, failure);
          pending.settle(err(failure));
        }
      },
    );
  };

  return {
    head: async ferret => {
      await flushNow();
      return readHead(ferret);
    },
    ensureFormat: ferret => {
      if (stopped) return Promise.resolve(false);
      void flushNow();
      let accepted = false;
      return link(
        async () => {
          const digest = requestDigest([ferret, TAIL_LOG_FORMAT]);
          const result = await mutate({
            request: { caller: SELF_CALLER, requestId: `tail-format-${digest.slice(0, 32)}`, digest, result: '{}' },
            statements: [
              {
                sql: 'DELETE FROM tail_log WHERE ferret = ? AND EXISTS (SELECT 1 FROM tail_view WHERE ferret = ? AND format < ?)',
                params: [ferret, ferret, TAIL_LOG_FORMAT],
              },
              {
                sql: "UPDATE tail_view SET epoch = epoch + 1, v = 0, registers = '{}', cursors = '{}', bytes = 0, format = ? WHERE ferret = ? AND format < ?",
                params: [TAIL_LOG_FORMAT, ferret, TAIL_LOG_FORMAT],
              },
            ],
          });
          accepted = result.ok;
        },
        () => {
          accepted = false;
        },
      ).then(() => accepted);
    },
    append: (entry, group) => {
      if (stopped) return Promise.resolve(err(failed('the tail log is stopped')));
      const size = bodyBytes(entry.body);
      if (size > MAX_BODY_BYTES) return Promise.resolve(err({ kind: 'too-large', bytes: size, cap: MAX_BODY_BYTES }));
      return new Promise(settle => {
        queue.push({ entry, settle, group });
        queued += size;
        if (queue.length >= limits.events || queued >= limits.bytes) void flushNow();
        else timer ??= deps.clock.after(milliseconds(limits.delayMs), () => void flushNow());
      });
    },
    checkpoint: saved => {
      if (stopped) return Promise.resolve(err(failed('the tail log is stopped')));
      void flushNow();
      let answer: DbResult<void> = err(failed('the checkpoint could not be made'));
      return link(
        async () => {
          const result = await mutate(checkpointOf(saved));
          answer = result.ok ? ok(undefined) : err(result.error);
        },
        failure => {
          answer = err(failure);
        },
      ).then(() => answer);
    },
    flush: flushNow,
    stop: async () => {
      stopped = true;
      await flushNow();
    },
  };
}
