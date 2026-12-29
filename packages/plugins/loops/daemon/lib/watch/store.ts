/**
 * The watch store (E12): the `watches` row and its Log (`checks`) over the loops worker-db. Every write is ONE `mutate`:
 * a request stamp, guarded statements. The compare-and-set that makes a retried check a no-op is here: a check is recorded
 * only while the row is still `active` and its last tick is still the one the caller read (a stop, a restart or a duplicate
 * changes one of the two, and the write then changes nothing).
 */
import { requestDigest, type DbFailure, type DbResult, SELF_CALLER, type WorkerDb } from '@ferretry/kernel/worker-db';
import { epochMs, instantFromEpochMs, type Instant } from '@ferretry/std';
import { z } from 'zod';
import {
  MAX_WATCH_LOG,
  MAX_WATCHES,
  type WatchCheckRow,
  type WatchSpec,
  WatchSpecSchema,
  type WatchState,
  WatchStatsSchema,
  type WatchStats,
} from '../../../contract/index.ts';
import { LoopsStoreError } from '../store.ts';
import { DAY_MS, FOLDED, heardReason, HELD, TOLD, TOLD_HEARD } from './step.ts';
import { BARRED, SELF_START_LIMIT } from '../../../contract/watch-wire.ts';
import { type EndWrite, insertEnd } from './window-end-store.ts';

export interface WatchRecord {
  readonly task: string;
  readonly state: WatchState;
  readonly spec: WatchSpec;
  readonly stats: WatchStats;
  readonly brokenReported: boolean;
  readonly lead: string;
  readonly creator: string;
  readonly approvedDigest: string | null;
  readonly approvedBy: string | null;
  readonly startedAt: number;
  /** Bumped by every start: a result of an older watch of this task is never written into a newer one. */
  readonly generation: number;
}

interface WatchRow {
  readonly task: string;
  readonly state: WatchState;
  readonly spec: string;
  readonly stats: string;
  readonly brokenReported: number;
  readonly lead: string;
  readonly creator: string;
  readonly approvedDigest: string | null;
  readonly approvedBy: string | null;
  readonly startedAt: number;
  readonly generation: number;
}

const COLUMNS = `task, state, spec_json AS spec, stats_json AS stats, broken_reported AS brokenReported, lead, creator,
  approved_digest AS approvedDigest, approved_by AS approvedBy, started_at AS startedAt, generation`;

const unwrap = <T>(result: DbResult<T>): T => {
  if (!result.ok) throw new LoopsStoreError(result.error);
  return result.value;
};

/** A stored row, parsed again: what the database holds is read as untrusted as what a route is sent. */
const recordOf = (row: WatchRow): WatchRecord => ({
  task: row.task,
  state: row.state,
  spec: WatchSpecSchema.parse(JSON.parse(row.spec)),
  stats: WatchStatsSchema.parse(JSON.parse(row.stats)),
  brokenReported: row.brokenReported === 1,
  lead: row.lead,
  creator: row.creator,
  approvedDigest: row.approvedDigest,
  approvedBy: row.approvedBy,
  startedAt: row.startedAt,
  generation: row.generation,
});

export interface NewWatch {
  readonly task: string;
  readonly spec: WatchSpec;
  readonly stats: WatchStats;
  readonly lead: string;
  readonly creator: string;
  readonly approvedDigest: string | null;
  readonly approvedBy: string | null;
  readonly startedAt: number;
}

/** A wake that was not sent: kept so it is sent again by itself, with the same send id. */
export interface UnsentWake {
  readonly task: string;
  readonly lead: string;
  readonly tickAt: number;
  readonly sendId: string;
  readonly message: string;
}

/** What one check writes: the new counter and flag, and the Log line of the tick it answers. */
export interface CheckWrite {
  readonly stats: WatchStats;
  readonly brokenReported: boolean;
  /** Set when the wake of this check could not be sent: it is stored in the same write as the check. */
  readonly unsent?: { readonly sendId: string; readonly message: string };
  readonly check: {
    readonly tickAt: Instant;
    readonly at: Instant;
    readonly outcome: 'quiet' | 'wake';
    readonly reason: string;
  };
}

/** The wakes one watch may hold unsent: the newest are kept. */
const MAX_UNSENT_WAKES = 20;
/** How many watches a lead holds that it started for itself and that stand approved: read in the write that gives one more. */
const SELF_HELD_BY_NEW =
  "SELECT count(*) FROM watches w WHERE w.state = 'active' AND w.approved_by = 'self' AND w.lead = ?";
const SELF_HELD_BY_EXCLUDED =
  "SELECT count(*) FROM watches w WHERE w.state = 'active' AND w.approved_by = 'self' AND w.lead = excluded.lead";

/** A Log line that was a message to the lead ({@link TOLD}). */
const WAS_TOLD = `(reason LIKE '%${TOLD}' OR reason LIKE '%${TOLD_HEARD}')`;

const CountSchema = z.object({ n: z.number().int() });

/** The text a compare-and-set reads back from `stats_json`: an absent last tick is the empty text. */
const lastTickText = (stats: WatchStats): string => stats.lastTickAt ?? '';

export class WatchStore {
  constructor(private readonly db: WorkerDb) {}

  async get(task: string): Promise<WatchRecord | undefined> {
    const rows = unwrap(await this.db.read<WatchRow>(`SELECT ${COLUMNS} FROM watches WHERE task = ? LIMIT 1`, [task]));
    return rows[0] === undefined ? undefined : recordOf(rows[0]);
  }

  /** The watches the timer looks at: active ones, at most `limit`, oldest first. */
  async active(limit: number): Promise<readonly WatchRecord[]> {
    const rows = unwrap(
      await this.db.page<WatchRow>(
        `SELECT ${COLUMNS} FROM watches WHERE state = 'active' ORDER BY started_at, task LIMIT ?`,
        [limit],
      ),
    );
    return rows.map(recordOf);
  }

  /** The tasks whose watch is active: what keeps a topic in use. The machine's cap bounds the list, so one read names them all. */
  async activeTasks(): Promise<readonly string[]> {
    const rows = unwrap(
      await this.db.page<{ task: string }>(
        `SELECT task FROM watches WHERE state = 'active' ORDER BY task LIMIT ${String(MAX_WATCHES)}`,
        [],
      ),
    );
    return rows.map(row => row.task);
  }

  /** Watches that are active (approved or waiting): what the cap counts. */
  /** How many ACTIVE watches this lead started by itself, without a yes (`approved_by = 'self'`): a ferret may hold {@link SELF_START_LIMIT} of them. (The ones that WAIT are not counted.) */
  async countSelf(lead: string): Promise<number> {
    const rows = unwrap(
      await this.db.read<unknown>(
        "SELECT count(*) AS n FROM watches WHERE state = 'active' AND approved_by = 'self' AND lead = ? LIMIT 1",
        [lead],
      ),
    );
    return CountSchema.parse(rows[0]).n;
  }

  /** The messages the watches this lead started alone sent since `sinceMs`, all of them together: the day's ten are the ferret's, not each watch's. */
  async toldBySelf(lead: string, sinceMs: number): Promise<number> {
    const rows = unwrap(
      await this.db.read<unknown>(
        `SELECT count(*) AS n FROM checks WHERE tick_at > ? AND ${WAS_TOLD}
           AND task IN (SELECT task FROM watches WHERE lead = ? AND creator = lead) LIMIT 1`,
        [sinceMs, lead],
      ),
    );
    return CountSchema.parse(rows[0]).n;
  }

  /**
   * Closes a start without a yes to this task until a person says yes: the last start was stopped by a person (`generation` of the stopped row), or a person turned
   * the question of a waiting watch away. A stop by the ferret itself marks nothing.
   */
  async bar(task: string, generation: number): Promise<void> {
    await this.stamped(
      'owner',
      `bar:${task}:${String(generation)}`,
      { op: 'bar', task, generation },
      [
        {
          sql: `UPDATE watches SET approved_by = '${BARRED}' WHERE task = ? AND generation = ? AND (state = 'stopped' OR approved_digest IS NULL)`,
          params: [task, generation],
        },
      ],
      task,
    );
  }

  async countActive(): Promise<number> {
    const rows = unwrap(
      await this.db.read<unknown>("SELECT count(*) AS n FROM watches WHERE state = 'active' LIMIT 1"),
    );
    return CountSchema.parse(rows[0]).n;
  }

  /** The newest checks of a watch, newest first. */
  async recent(task: string, limit: number): Promise<readonly WatchCheckRow[]> {
    const rows = unwrap(
      await this.db.page<{ tickAt: number; at: number; outcome: 'quiet' | 'wake'; reason: string }>(
        'SELECT tick_at AS tickAt, at, outcome, reason FROM checks WHERE task = ? ORDER BY tick_at DESC LIMIT ?',
        [task, limit],
      ),
    );
    return rows.map(row => ({
      tickAt: instantFromEpochMs(row.tickAt),
      at: instantFromEpochMs(row.at),
      outcome: row.outcome,
      reason: row.reason,
    }));
  }

  /**
   * Starts a watch. A watch that is `active` is refused (`exists`): it is stopped first. A stopped or ended one is replaced,
   * with a clean Log. Replayed with the same request id, the first answer stands.
   */
  async start(caller: string, requestId: string, watch: NewWatch): Promise<'started' | 'exists'> {
    const answer = await this.stamped(
      caller,
      requestId,
      { op: 'start', ...watch },
      [
        {
          // A watch a FERRET starts keeps what its last day told, whatever road the start takes: stop and start again must not begin a day of ten messages anew.
          sql: `DELETE FROM checks WHERE task = ? AND NOT EXISTS (SELECT 1 FROM watches WHERE task = ? AND state = 'active')
                  AND NOT (? = 1 AND tick_at > ? AND ${WAS_TOLD})`,
          params: [watch.task, watch.task, watch.creator === watch.lead ? 1 : 0, watch.startedAt - DAY_MS],
        },
        {
          sql: `DELETE FROM unsent_wakes WHERE task = ? AND NOT EXISTS (SELECT 1 FROM watches WHERE task = ? AND state = 'active')`,
          params: [watch.task, watch.task],
        },
        {
          sql: `DELETE FROM window_ends WHERE task = ? AND NOT EXISTS (SELECT 1 FROM watches WHERE task = ? AND state = 'active')`,
          params: [watch.task, watch.task],
        },
        {
          // The yes a watch gives ITSELF is decided in this very write, not only before it: a lead that already holds the limit (two starts in one second),
          // or a task whose start is barred (a person stopped it, or a taken-back yes), gets a watch that WAITS. The bar stays through a start that waits and
          // only a person's yes lifts it.
          sql: `INSERT INTO watches (task, state, spec_json, stats_json, broken_reported, lead, creator, approved_digest, approved_by, started_at, generation)
                VALUES (?, 'active', ?, ?, 0, ?, ?,
                  CASE WHEN ? = 'self' AND (${SELF_HELD_BY_NEW}) >= ${String(SELF_START_LIMIT)} THEN NULL ELSE ? END,
                  CASE WHEN ? = 'self' AND (${SELF_HELD_BY_NEW}) >= ${String(SELF_START_LIMIT)} THEN NULL ELSE ? END, ?, 1)
                ON CONFLICT (task) DO UPDATE SET state = 'active', spec_json = excluded.spec_json, stats_json = excluded.stats_json,
                  broken_reported = 0, lead = excluded.lead, creator = excluded.creator,
                  approved_digest = CASE WHEN excluded.approved_by = 'self'
                      AND (watches.approved_by = '${BARRED}' OR (${SELF_HELD_BY_EXCLUDED}) >= ${String(SELF_START_LIMIT)}) THEN NULL ELSE excluded.approved_digest END,
                  approved_by = CASE
                      WHEN excluded.approved_by IS NULL AND watches.approved_by = '${BARRED}' THEN '${BARRED}'
                      WHEN excluded.approved_by = 'self' AND watches.approved_by = '${BARRED}' THEN '${BARRED}'
                      WHEN excluded.approved_by = 'self' AND (${SELF_HELD_BY_EXCLUDED}) >= ${String(SELF_START_LIMIT)} THEN NULL
                      ELSE excluded.approved_by END,
                  started_at = excluded.started_at,
                  generation = watches.generation + 1
                  WHERE watches.state <> 'active'`,
          params: [
            watch.task,
            JSON.stringify(watch.spec),
            JSON.stringify(watch.stats),
            watch.lead,
            watch.creator,
            watch.approvedBy,
            watch.lead,
            watch.approvedDigest,
            watch.approvedBy,
            watch.lead,
            watch.approvedBy,
            watch.startedAt,
          ],
          expectChanges: 1,
        },
      ],
      watch.task,
    );
    return answer === 'stale' ? 'exists' : 'started';
  }

  /**
   * The owner's approval of exactly the digest they read, for exactly the watch they read: it lands only while the watch is still
   * the SAME one (its generation), so a stop and a new start between the read and the press can never carry an approval over.
   * `stale` when the watch is gone, stopped or another start now.
   */
  async approve(
    caller: string,
    requestId: string,
    task: string,
    digest: string,
    generation: number,
  ): Promise<'approved' | 'stale'> {
    const answer = await this.stamped(
      caller,
      requestId,
      { op: 'approve', task, digest, generation },
      [
        {
          sql: `UPDATE watches SET approved_digest = ?, approved_by = ? WHERE task = ? AND state = 'active' AND generation = ?`,
          params: [digest, caller, task, generation],
          expectChanges: 1,
        },
      ],
      task,
    );
    return answer === 'stale' ? 'stale' : 'approved';
  }

  /**
   * Takes back a yes the watch gave ITSELF (`approved_by = 'self'`), only while it is still this start of it: the watch waits, and the owner is
   * asked once, as for any watch that was never approved. A yes the OWNER gave is never taken back here. `stale`: nothing was withdrawn.
   */
  async withdraw(task: string, generation: number): Promise<'withdrawn' | 'stale'> {
    const answer = await this.stamped(
      SELF_CALLER,
      `withdraw:${task}:${String(generation)}`,
      { op: 'withdraw', task, generation },
      [
        {
          sql: `UPDATE watches SET approved_digest = NULL, approved_by = '${BARRED}'
                  WHERE task = ? AND state = 'active' AND generation = ? AND approved_by = 'self'`,
          params: [task, generation],
          expectChanges: 1,
        },
      ],
      task,
    );
    return answer === 'stale' ? 'stale' : 'withdrawn';
  }

  /**
   * Records one finished check, only if the watch is still the SAME watch (its generation), still `active` and its last tick is
   * still `before`'s. Answers `recorded`, or `stale` (a stop, a restart or a duplicate got there first: nothing was written, the
   * check does not count). A wake that could not be sent is stored in the same write.
   */
  async record(task: string, before: WatchRecord, write: CheckWrite): Promise<'recorded' | 'stale'> {
    const tick = epochMs(write.check.tickAt);
    const answer = await this.stamped(
      SELF_CALLER,
      `check:${task}:${String(before.generation)}:${String(tick)}`,
      { op: 'check', task, tick, stats: write.stats },
      [
        {
          sql: `UPDATE watches SET stats_json = ?, broken_reported = ?
                  WHERE task = ? AND state = 'active' AND generation = ?
                    AND coalesce(json_extract(stats_json, '$.lastTickAt'), '') = ?`,
          params: [
            JSON.stringify(write.stats),
            write.brokenReported ? 1 : 0,
            task,
            before.generation,
            lastTickText(before.stats),
          ],
          expectChanges: 1,
        },
        {
          sql: `INSERT INTO checks (task, tick_at, at, outcome, reason) VALUES (?, ?, ?, ?, ?) ON CONFLICT (task, tick_at) DO NOTHING`,
          params: [task, tick, epochMs(write.check.at), write.check.outcome, write.check.reason],
          expectChanges: 1,
        },
        {
          // The messages of the last 24 hours outlive the Log's own bound: they are what the limit of a day is counted from.
          sql: `DELETE FROM checks WHERE task = ? AND tick_at < coalesce(
                  (SELECT tick_at FROM checks WHERE task = ? ORDER BY tick_at DESC LIMIT 1 OFFSET ?), 0)
                  AND NOT (tick_at > ? AND ${WAS_TOLD})`,
          params: [task, task, MAX_WATCH_LOG - 1, tick - DAY_MS],
        },
        ...(write.unsent === undefined
          ? []
          : [
              {
                sql: `INSERT INTO unsent_wakes (task, tick_at, send_id, message) VALUES (?, ?, ?, ?) ON CONFLICT (task, tick_at) DO NOTHING`,
                params: [task, tick, write.unsent.sendId, write.unsent.message],
              },
              {
                sql: `DELETE FROM unsent_wakes WHERE task = ? AND tick_at < coalesce(
                        (SELECT tick_at FROM unsent_wakes WHERE task = ? ORDER BY tick_at DESC LIMIT 1 OFFSET ?), 0)`,
                params: [task, task, MAX_UNSENT_WAKES - 1],
              },
            ]),
      ],
      task,
    );
    return answer === 'stale' ? 'stale' : 'recorded';
  }

  /**
   * A check that does NOT count (its probe ran past its time): the tick is CONSUMED, as a missed one, so the next fire does
   * not run the probe again for it. No Log line, no counter. Guarded like {@link record}.
   */
  async consume(task: string, before: WatchRecord, tick: Instant): Promise<'consumed' | 'stale'> {
    const answer = await this.stamped(
      SELF_CALLER,
      `consume:${task}:${String(before.generation)}:${String(epochMs(tick))}`,
      { op: 'consume', task, tick: epochMs(tick) },
      [
        {
          sql: `UPDATE watches SET stats_json = json_set(stats_json, '$.lastTickAt', ?)
                  WHERE task = ? AND state = 'active' AND generation = ?
                    AND coalesce(json_extract(stats_json, '$.lastTickAt'), '') = ?`,
          params: [tick, task, before.generation, lastTickText(before.stats)],
          expectChanges: 1,
        },
      ],
      task,
    );
    return answer === 'stale' ? 'stale' : 'consumed';
  }

  /**
   * Forgets what the lead was told, and nothing else: the newest Log line (when it woke) is marked as heard, and a broken probe counts as
   * not reported. The spec, the approval, the counter and the place on the grid stay. `stale`: the watch is gone, stopped or another start now.
   */
  async heard(
    caller: string,
    requestId: string,
    before: Pick<WatchRecord, 'task' | 'generation'>,
  ): Promise<'heard' | 'stale'> {
    const { task, generation } = before;
    const [last] = await this.recent(task, 1);
    const answer = await this.stamped(
      caller,
      requestId,
      { op: 'heard', task, generation },
      [
        {
          sql: `UPDATE watches SET broken_reported = 0 WHERE task = ? AND state = 'active' AND generation = ?`,
          params: [task, generation],
          expectChanges: 1,
        },
        ...(last?.outcome === 'wake'
          ? [
              {
                sql: 'UPDATE checks SET reason = ? WHERE task = ? AND tick_at = ?',
                params: [heardReason(last.reason), task, epochMs(last.tickAt)],
              },
            ]
          : []),
      ],
      task,
    );
    return answer === 'stale' ? 'stale' : 'heard';
  }

  /** Moves an active watch to `stopped` or `ended` with the counter Part D computed, guarded like {@link record}. */
  async finish(
    task: string,
    before: WatchRecord,
    state: 'stopped' | 'ended',
    stats: WatchStats,
    end?: EndWrite,
    bar = false,
  ): Promise<'done' | 'stale'> {
    const answer = await this.stamped(
      SELF_CALLER,
      `finish:${task}:${String(before.generation)}:${state}:${lastTickText(before.stats)}`,
      { op: 'finish', task, state, stats },
      [
        {
          sql: `UPDATE watches SET state = ?, stats_json = ?
                  WHERE task = ? AND state = 'active' AND generation = ?
                    AND coalesce(json_extract(stats_json, '$.lastTickAt'), '') = ?`,
          params: [state, JSON.stringify(stats), task, before.generation, lastTickText(before.stats)],
          expectChanges: 1,
        },
        // A person's stop bars a start without a yes to this task until a person says yes (point 176): in this very write.
        ...(bar
          ? [
              {
                sql: `UPDATE watches SET approved_by = '${BARRED}' WHERE task = ? AND generation = ?`,
                params: [task, before.generation],
              },
            ]
          : []),
        // A stopped watch tells nobody anything more; an ended one still delivers what it could not send.
        ...(state === 'stopped' ? [{ sql: 'DELETE FROM unsent_wakes WHERE task = ?', params: [task] }] : []),
        // How the window ended is kept in the same write (E14), so a crash after it loses nothing.
        ...(end === undefined ? [] : [insertEnd(task, before.generation, end)]),
      ],
      task,
    );
    return answer === 'stale' ? 'stale' : 'done';
  }

  /** Wakes waiting to be sent again, oldest first; one older than `notBeforeMs` is not offered again (a lead told a day late is told nothing). */
  async unsent(limit: number, notBeforeMs: number): Promise<readonly UnsentWake[]> {
    return unwrap(
      await this.db.page<UnsentWake>(
        `SELECT u.task AS task, w.lead AS lead, u.tick_at AS tickAt, u.send_id AS sendId, u.message AS message
           FROM unsent_wakes u JOIN watches w ON w.task = u.task
           WHERE w.state <> 'stopped' AND u.tick_at >= ? ORDER BY u.tick_at, u.task LIMIT ?`,
        [notBeforeMs, limit],
      ),
    );
  }

  /** Whether a wake of this watch still waits to be sent: one older than `notBeforeMs` never is ({@link unsent}). */
  async owes(task: string, notBeforeMs: number): Promise<boolean> {
    const rows = await this.db.page<{ task: string }>(
      'SELECT task FROM unsent_wakes WHERE task = ? AND tick_at >= ? LIMIT 1',
      [task, notBeforeMs],
    );
    return unwrap(rows).length > 0;
  }

  /**
   * What a new message has to know: how many this watch sent after `sinceMs`, and how many findings wait in the Log since the last one. `but` are the checks
   * whose message is being written now. `more`: the Log is full, so older ones may be gone.
   */
  async messages(
    task: string,
    sinceMs: number,
    but: readonly number[] = [],
  ): Promise<{ readonly told: number; readonly waiting: number; readonly more: boolean }> {
    const sent = unwrap(
      await this.db.page<{ tickAt: number }>(
        `SELECT tick_at AS tickAt FROM checks WHERE task = ? AND ${WAS_TOLD} ORDER BY tick_at DESC LIMIT ?`,
        [task, MAX_WATCH_LOG],
      ),
    )
      .map(row => row.tickAt)
      .filter(at => !but.includes(at));
    const held = unwrap(
      await this.db.page<{ n: number; kept: number }>(
        `SELECT count(CASE WHEN tick_at > ? AND reason LIKE '%${HELD}' THEN 1 END) AS n, count(*) AS kept FROM checks WHERE task = ? LIMIT 1`,
        [sent[0] ?? 0, task],
      ),
    )[0];
    return {
      told: sent.filter(at => at > sinceMs).length,
      waiting: held?.n ?? 0,
      more: (held?.kept ?? 0) >= MAX_WATCH_LOG,
    };
  }

  /** The wake was sent: it is not kept. `folded`: it went out in the message of a later one, so its Log line is no message of its own. */
  async sent(task: string, tickAt: number, folded = false): Promise<void> {
    await this.stamped(
      SELF_CALLER,
      `sent:${task}:${String(tickAt)}`,
      { op: 'sent', task, tickAt },
      [
        { sql: 'DELETE FROM unsent_wakes WHERE task = ? AND tick_at = ?', params: [task, tickAt] },
        ...(folded
          ? [
              {
                sql: `UPDATE checks SET reason = substr(reason, 1, length(reason) - ${String(TOLD.length)}) || '${FOLDED}' WHERE task = ? AND tick_at = ? AND reason LIKE '%${TOLD}'`,
                params: [task, tickAt],
              },
            ]
          : []),
      ],
      task,
    );
  }

  private async stamped(
    caller: string,
    requestId: string,
    payload: unknown,
    statements: readonly {
      readonly sql: string;
      readonly params?: readonly unknown[];
      readonly expectChanges?: number;
    }[],
    task: string,
  ): Promise<'ok' | 'stale'> {
    const answer = await this.db.mutate({
      request: { caller, requestId, digest: requestDigest(payload), result: '{"ok":true}' },
      statements: [...statements],
      changes: [{ entity: 'watch', id: task, tombstone: false }],
    });
    if (!answer.ok) {
      // `conflict`: this request id was already answered for different words, so the tick is already recorded.
      if (answer.error.kind === 'stale' || answer.error.kind === 'conflict') return 'stale';
      throw new LoopsStoreError(answer.error satisfies DbFailure);
    }
    return 'ok';
  }
}
