/**
 * The engine's own reads and writes of the start intents and role rows (`round_starts`, `round_roles`): no table and no column is new.
 * What the ledger does (write an intent, record a launch) is called there. Here is what only the engine asks: who
 * sits where with the moment their clock began, a builder woken for a further turn, a ferret that stands in the start line, and which
 * ferrets of a finished round are still to be stopped.
 */
import { SELF_CALLER, type WorkerDb } from '@ferretry/kernel/worker-db';
import { BUILDER_SEAT, loopRoleOf } from '../../../contract/index.ts';
import { type LoopsStore, unwrap } from '../store.ts';
import type { StartSeat } from '../rounds/ledger.ts';

/** A seat's start as saved; `attempt` is the stored `visit`: a builder's turn, or which ferret in a row sits there. */
export interface SeatRow extends StartSeat {
  readonly savedAt: number;
  /** When its ferret was recorded (or last seen waiting in the line); `null` before. */
  readonly startedAt: number | null;
}

/** A recorded ferret of a rebuild run that nobody has seen ended. */
export interface UnendedSeat {
  readonly task: string;
  readonly round: number;
  readonly ferret: string;
  readonly generation: number;
  readonly lead: string;
}

export interface SeatOfFerret {
  readonly role: string;
  readonly generation: number;
  readonly round: number;
  readonly open: boolean;
}

const PAGE = 200;

export class SeatStore {
  constructor(
    private readonly store: LoopsStore,
    private readonly db: WorkerDb,
  ) {}

  async seats(task: string, round: number): Promise<readonly SeatRow[]> {
    return unwrap(
      await this.db.page<SeatRow>(
        `SELECT s.task AS task, s.round AS round, s.slot AS slot, s.visit AS visit, s.generation AS generation, s.role AS role,
                s.request_id AS requestId, s.runtime AS runtime, s.title AS title, s.base_sha AS baseSha, s.ferret AS ferret,
                s.created_at AS savedAt, r.started_at AS startedAt
           FROM round_starts s LEFT JOIN round_roles r ON r.task = s.task AND r.round = s.round AND r.ferret = s.ferret
          WHERE s.task = ? AND s.round = ? ORDER BY s.slot, s.visit LIMIT ?`,
        [task, round, PAGE],
      ),
    );
  }

  /** The same ferret goes on in a further turn: its new turn names it, its clock begins now, and it counts as running again. */
  async woken(seat: StartSeat, ferret: string, at: number): Promise<boolean> {
    const written = await this.store.write(
      {
        caller: SELF_CALLER,
        requestId: `woken:${seat.requestId}:${String(seat.generation)}`,
        payload: { requestId: seat.requestId, ferret },
      },
      [
        {
          sql: `UPDATE round_starts SET ferret = ?, created_at = ? WHERE task = ? AND round = ? AND slot = ? AND visit = ? AND ferret IS NULL
                  AND EXISTS (SELECT 1 FROM round_runs WHERE task = ? AND state = 'active' AND generation = ?)`,
          params: [ferret, at, seat.task, seat.round, seat.slot, seat.visit, seat.task, seat.generation],
          expectChanges: 1,
        },
        {
          sql: 'UPDATE round_roles SET ended_at = NULL WHERE task = ? AND round = ? AND ferret = ?',
          params: [seat.task, seat.round, ferret],
        },
      ],
      { entity: 'round', id: seat.task },
    );
    return written.ok;
  }

  /** The same ferret runs again in the SAME turn (it was stopped by its login): its clock begins now, and it counts as running again. */
  async resumed(seat: StartSeat, ferret: string, at: number): Promise<boolean> {
    const written = await this.store.write(
      {
        caller: SELF_CALLER,
        requestId: `resumed:${seat.requestId}:${String(seat.generation)}:${String(at)}`,
        payload: { requestId: seat.requestId, ferret },
      },
      [
        {
          sql: `UPDATE round_starts SET created_at = ? WHERE task = ? AND round = ? AND slot = ? AND visit = ? AND ferret = ?
                  AND EXISTS (SELECT 1 FROM round_runs WHERE task = ? AND state = 'active' AND generation = ?)`,
          params: [at, seat.task, seat.round, seat.slot, seat.visit, ferret, seat.task, seat.generation],
          expectChanges: 1,
        },
        {
          sql: 'UPDATE round_roles SET ended_at = NULL WHERE task = ? AND round = ? AND ferret = ?',
          params: [seat.task, seat.round, ferret],
        },
      ],
      { entity: 'round', id: seat.task },
    );
    return written.ok;
  }

  /** It stands in the start line and does not run: its clock begins at the last moment it was seen waiting. */
  async stillWaits(seat: Pick<StartSeat, 'task' | 'round'>, ferret: string, at: number): Promise<void> {
    await this.store.writeSelf(
      `seat-waits:${ferret}:${String(at)}`,
      { ferret, at },
      [
        {
          sql: 'UPDATE round_roles SET started_at = ? WHERE task = ? AND round = ? AND ferret = ? AND started_at < ?',
          params: [at, seat.task, seat.round, ferret, at],
        },
      ],
      { entity: 'round', id: seat.task },
    );
  }

  /** The ferrets a closed round of a rebuild run that GOES ON left: each is to be stopped, with its helpers. */
  async leftOver(): Promise<readonly UnendedSeat[]> {
    return unwrap(
      await this.db.page<UnendedSeat>(
        `SELECT r.task AS task, r.round AS round, r.ferret AS ferret, r.generation AS generation, r.lead AS lead
           FROM round_roles r JOIN round_runs p ON p.task = r.task JOIN rounds d ON d.task = r.task AND d.n = r.round
          WHERE r.ended_at IS NULL AND d.state = 'closed' AND p.state = 'active' AND p.generation = r.generation AND r.slot IN (SELECT slot FROM round_starts
                 WHERE task = r.task AND round = r.round AND ferret = r.ferret AND request_id LIKE 'rebuild:%')
          ORDER BY r.started_at LIMIT ?`,
        [PAGE],
      ),
    );
  }

  /**
   * The builders of the CLOSED rounds of this run, those seen ended too: the owner may bring one back later (run-family.ts leaves that alone on
   * purpose), and then it works in a folder where a newer builder works. Few rows: a run has a handful of rounds.
   */
  async buildersOfClosedRounds(task: string, generation: number): Promise<readonly UnendedSeat[]> {
    return unwrap(
      await this.db.page<UnendedSeat>(
        `SELECT r.task AS task, r.round AS round, r.ferret AS ferret, r.generation AS generation, r.lead AS lead
           FROM round_roles r JOIN rounds d ON d.task = r.task AND d.n = r.round
          WHERE r.task = ? AND r.generation = ? AND d.state = 'closed' AND r.slot = ? ORDER BY r.round, r.started_at LIMIT ?`,
        [task, generation, BUILDER_SEAT, PAGE],
      ),
    );
  }

  async ended(seat: UnendedSeat, at: number): Promise<void> {
    await this.store.writeSelf(
      `seat-ended:${seat.task}:${String(seat.round)}:${seat.ferret}`,
      { seat },
      [
        {
          sql: 'UPDATE round_roles SET ended_at = ? WHERE task = ? AND round = ? AND ferret = ? AND ended_at IS NULL',
          params: [at, seat.task, seat.round, seat.ferret],
        },
      ],
      { entity: 'round', id: seat.task },
    );
  }

  /** Everybody who ever sat in this run. */
  async ferretsOf(task: string, generation: number): Promise<readonly string[]> {
    const rows = unwrap(
      await this.db.page<{ readonly ferret: string }>(
        'SELECT DISTINCT ferret FROM round_roles WHERE task = ? AND generation = ? ORDER BY ferret LIMIT ?',
        [task, generation, PAGE],
      ),
    );
    return rows.map(row => row.ferret);
  }

  /** The newest seat a ferret holds for a task, and whether its round is the one that is open now. */
  async seatOf(task: string, ferret: string): Promise<SeatOfFerret | undefined> {
    const rows = unwrap(
      await this.db.read<Omit<SeatOfFerret, 'role' | 'open'> & { readonly slot: string; readonly open: number }>(
        `SELECT s.slot AS slot, s.generation AS generation, s.round AS round,
                (d.state != 'closed' AND p.state = 'active' AND p.generation = s.generation) AS open
           FROM round_starts s JOIN rounds d ON d.task = s.task AND d.n = s.round JOIN round_runs p ON p.task = s.task
          WHERE s.task = ? AND s.ferret = ? AND s.request_id LIKE 'rebuild:%' ORDER BY s.round DESC, s.visit DESC LIMIT 1`,
        [task, ferret],
      ),
    );
    const [row] = rows;
    const role = row === undefined ? undefined : loopRoleOf(row.slot);
    return row === undefined || role === undefined
      ? undefined
      : { role, generation: row.generation, round: row.round, open: row.open === 1 };
  }

  /** Whether a line was already stored for the lead about this moment of the round. */
  async told(
    run: { readonly task: string; readonly generation: number },
    round: { readonly n: number; readonly visit: number },
    kind: string,
  ): Promise<boolean> {
    const rows = unwrap(
      await this.db.read<{ readonly one: number }>(
        `SELECT 1 AS one FROM round_outbox WHERE task = ? AND generation = ? AND round = ? AND visit = ? AND kind = ? LIMIT 1`,
        [run.task, run.generation, round.n, round.visit, kind],
      ),
    );
    return rows.length > 0;
  }

  /** A line for the lead about a run that is over already (the ledger's own `enqueue` speaks only of running ones). Once per kind. */
  async tellAfter(
    run: { readonly task: string; readonly generation: number; readonly lead: string },
    kind: string,
    text: string,
    at: number,
  ): Promise<void> {
    await this.store.writeSelf(
      `after-end:${run.task}:${String(run.generation)}:${kind}`,
      { task: run.task, generation: run.generation, kind },
      [
        {
          sql: `INSERT INTO round_outbox (task, generation, round, visit, kind, terminal, recipient, message, created_at)
                  SELECT ?, ?, COALESCE((SELECT MAX(n) FROM rounds WHERE task = ? AND generation = ?), 0), 0, ?, 1, ?, ?, ?
                  WHERE 1 ON CONFLICT (task, generation, round, visit, kind) DO NOTHING`,
          params: [
            run.task,
            run.generation,
            run.task,
            run.generation,
            kind,
            run.lead,
            JSON.stringify({ type: 'text', text, note: true, wake: true }),
            at,
          ],
        },
      ],
      { entity: 'round', id: run.task },
    );
  }

  /**
   * The runs that ended after `since`, the newest first, and every earlier run of a task that runs or ended since: `round_runs` holds
   * only the newest run of a task, so the ones before it are read from their rounds.
   */
  async finishedSince(since: number): Promise<readonly { readonly task: string; readonly generation: number }[]> {
    return unwrap(
      await this.db.page<{ readonly task: string; readonly generation: number }>(
        `SELECT task, generation, ended_at AS endedAt FROM round_runs WHERE state != 'active' AND ended_at >= ?
           UNION ALL
         SELECT r.task AS task, r.generation AS generation, MAX(r.ended_at) AS endedAt
           FROM rounds r JOIN round_runs p ON p.task = r.task
          WHERE r.generation < p.generation AND (p.state = 'active' OR p.ended_at >= ?) GROUP BY r.task, r.generation
          ORDER BY endedAt DESC LIMIT ?`,
        [since, since, PAGE],
      ),
    );
  }
}
