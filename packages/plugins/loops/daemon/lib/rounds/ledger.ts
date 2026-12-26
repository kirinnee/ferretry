/**
 * THE LEDGER (E10 fix 2): every write the round runner makes that must hold only while its IDENTITY holds, and the outbox it tells
 * from. One place, so there is one guard.
 *
 * THE IDENTITY of a step is `(task, run generation, round n, round rev, approved spec digest)`: the run must still be ACTIVE at that
 * generation, and the round must still be open at that `rev` (every accepted write of a round counts in it, so an unchanged rev IS
 * an unchanged state, visit, head and checkpoint) and under that spec. Every write below carries the identity in its WHERE clause,
 * so it is judged INSIDE the store's transaction: a stop, a restart, a head move or a re-versioned spec lands nothing.
 *
 * DECIDE, THEN TELL. A decision (a pass, a trip, a stop, a missed round, the next round) is ONE transaction: the run's end, the
 * round's close (or the next round's open) and the outbox rows that tell it. Nothing is told by a step from memory; the runner's
 * tick delivers the outbox afterwards, a part at a time, until each part lands. A decision that is not stored has no outbox row.
 *
 * START INTENTS. What a role will be started with (its request id, runtime, the exact prompt) and the head its work starts FROM are
 * written together BEFORE the launch; a replay launches the saved row and never re-reads the head.
 */
import { SELF_CALLER, type Statement, type WorkerDb } from '@ferretry/kernel/worker-db';
import { z } from 'zod';
import { BreakerReasonSchema, type NeedMarks, OWNER_CHOICES, type RoundRole } from '../../../contract/index.ts';
import { type RoundPatch, roundSets } from '../round-store.ts';
import { type LoopsStore, unwrap } from '../store.ts';

/** The identity a guarded write names. */
export interface Epoch {
  readonly task: string;
  readonly generation: number;
  readonly n: number;
  readonly rev: number;
  /** The digest of the approved spec the round opened under. */
  readonly spec: string;
}

/** What is told, as it is stored: a line for the task's note and the lead's inbox, or the pass (told after the board move). */
/** @public The messages the round outbox stores in `round_outbox.message` (named by `scripts/validate/stored-columns.ts`). */
export const OutboxMessageSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('text'), text: z.string().min(1), note: z.boolean(), wake: z.boolean() }),
  z.strictObject({
    type: z.literal('pass'),
    sha: z.string().min(1),
    spec: z.string().min(1),
    unverified: z.number().int().min(0),
    pr: z.string().nullable(),
    /** How many live PRs the task held when there was none to name (absent or 0: it held none): the notice says which it is. */
    prLinks: z.number().int().min(0).optional(),
  }),
  // A breaker trip (E11): the Board's stage move, the owner-items reconcile raises the owner's item (three choices offered), then the lead's note and wake.
  z.strictObject({
    type: z.literal('trip'),
    stage: z.enum(['stalled', 'failed']),
    text: z.string().min(1),
    reasons: z.array(BreakerReasonSchema).min(1),
    choices: z.array(z.enum(OWNER_CHOICES)).min(1),
  }),
]);
type OutboxMessage = z.infer<typeof OutboxMessageSchema>;

/** One thing to tell. `visit` says which checkpoint of the round it is about; `terminal` says a stored decision owns it. */
export interface OutboxEntry {
  readonly round: number;
  readonly visit: number;
  readonly kind: string;
  readonly terminal: boolean;
  readonly recipient: string;
  readonly message: OutboxMessage;
}

/** An outbox row as it stands: what was told, what is still owed. */
export interface PendingEntry extends OutboxEntry {
  readonly seq: number;
  readonly task: string;
  readonly generation: number;
  /** The board's answer to the built move, once it was made (JSON), so a retry tells the same words. */
  readonly built: string | null;
  readonly noted: boolean;
  readonly sent: boolean;
  readonly tries: number;
  readonly createdAt: number;
  /** The run the row is about: its lead, and where it stands. */
  readonly lead: string;
  readonly runState: string;
  readonly runGeneration: number;
}

/** A start intent: everything a launch needs, written before it. */
export interface StartIntent {
  readonly task: string;
  readonly round: number;
  readonly slot: string;
  readonly visit: number;
  readonly generation: number;
  readonly role: RoundRole;
  readonly requestId: string;
  readonly runtime: string;
  readonly title: string;
  readonly prompt: string;
  /** The head the work starts from (what a "new commit" is measured against); for a reviewer, the head it reviews. */
  readonly baseSha: string;
  /** The ferret the launch answered; `null` until it landed. */
  readonly ferret: string | null;
}

/** The judge's "another round": the commit it judged and why. */
export interface RecordedJudgement {
  readonly head: string;
  readonly reasons: readonly string[];
}

/** What a guarded round write may add: a guard it loses to, and the open-needs snapshot of the CHANGES judgement it records. */
export interface StepOptions {
  /** The write lands only when NO row answers this query (an answer that won the race, for a miss). */
  readonly unless?: { readonly sql: string; readonly params: readonly unknown[] };
  readonly judged?: NeedMarks;
  /** The design review of this round (whatever head and visit it was about) goes in the SAME transaction (a push voided it, and the visit moves). */
  readonly voidDesign?: { readonly round: number };
}

/** The run generation is still the task's ACTIVE one. Its two parameters: the task, the generation. */
const RUN_ACTIVE = `EXISTS (SELECT 1 FROM round_runs WHERE task = ? AND state = 'active' AND generation = ?)`;
/** The round is open at exactly this identity. Its five parameters: task, n, generation, rev, spec digest. */
const ROUND_AT = `task = ? AND n = ? AND generation = ? AND rev = ? AND spec_digest = ? AND state != 'closed'`;

const roundAt = (epoch: Epoch): readonly unknown[] => [epoch.task, epoch.n, epoch.generation, epoch.rev, epoch.spec];
const runActive = (epoch: Pick<Epoch, 'task' | 'generation'>): readonly unknown[] => [epoch.task, epoch.generation];

const OUTBOX_COLUMNS = `o.seq AS seq, o.task AS task, o.generation AS generation, o.round AS round, o.visit AS visit, o.kind AS kind,
  o.terminal AS terminal, o.recipient AS recipient, o.message AS message, o.built AS built, o.noted AS noted, o.sent AS sent,
  o.tries AS tries, o.created_at AS createdAt, p.lead AS lead, p.state AS runState, p.generation AS runGeneration`;

interface OutboxRow {
  readonly seq: number;
  readonly task: string;
  readonly generation: number;
  readonly round: number;
  readonly visit: number;
  readonly kind: string;
  readonly terminal: number;
  readonly recipient: string;
  readonly message: string;
  readonly built: string | null;
  readonly noted: number;
  readonly sent: number;
  readonly tries: number;
  readonly createdAt: number;
  readonly lead: string;
  readonly runState: string;
  readonly runGeneration: number;
}

/** A saved seat WITHOUT its prompt: what every read of the round's starts needs, however long a prompt is. */
export type StartSeat = Omit<StartIntent, 'prompt'>;

/** The most outbox rows one delivery pass takes: a pass is a few rows, and a backlog is worked off over ticks. */
const PENDING_PAGE = 100;

export class Ledger {
  constructor(
    private readonly store: LoopsStore,
    private readonly db: WorkerDb,
  ) {}

  // ── the guard's read ─────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Whether the identity still holds: the run is active at the generation and the round is open at the rev under the spec. */
  async holds(epoch: Epoch): Promise<boolean> {
    const rows = unwrap(
      await this.db.read<{ one: number }>(
        `SELECT 1 AS one WHERE ${RUN_ACTIVE} AND EXISTS (SELECT 1 FROM rounds WHERE ${ROUND_AT}) LIMIT 1`,
        [...runActive(epoch), ...roundAt(epoch)],
      ),
    );
    return rows.length > 0;
  }

  // ── rounds ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Opens round `n` for a run, under the spec digest it will be judged against. Only while the run is active. */
  async open(
    run: { readonly task: string; readonly generation: number },
    n: number,
    startedAt: number,
    spec: string,
  ): Promise<void> {
    await this.store.writeSelf(
      `round-open:${run.task}:${String(run.generation)}:${String(n)}`,
      { task: run.task, generation: run.generation, n, spec },
      [
        {
          sql: `INSERT INTO rounds (task, n, state, started_at, generation, spec_digest)
                  SELECT ?, ?, 'building', ?, ?, ? WHERE ${RUN_ACTIVE} ON CONFLICT (task, n) DO NOTHING`,
          params: [run.task, n, startedAt, run.generation, spec, ...runActive(run)],
        },
      ],
      { entity: 'round', id: run.task },
    );
  }

  /**
   * One step of a round: the named keys change (and the rev counts it) only while the identity holds, and the outbox rows of
   * what it tells land in the SAME transaction. `false` says the identity did not hold and nothing was written.
   */
  async step(
    epoch: Epoch,
    kind: string,
    given: RoundPatch,
    startedAt: number,
    outbox: readonly OutboxEntry[] = [],
    opts: StepOptions = {},
  ): Promise<boolean> {
    const { sets, params, patch } = roundSets(epoch.task, epoch.n, given);
    const unless = opts.unless === undefined ? '' : ` AND NOT EXISTS (${opts.unless.sql})`;
    const written = await this.store.write(
      {
        caller: SELF_CALLER,
        requestId: `round-${kind}:${epoch.task}:${String(epoch.generation)}:${String(epoch.n)}:${String(epoch.rev)}`,
        payload: { task: epoch.task, n: epoch.n, patch, epoch },
      },
      [
        {
          sql: `UPDATE rounds SET ${sets.join(', ')}, rev = rev + 1 WHERE ${ROUND_AT} AND ${RUN_ACTIVE}${unless}`,
          params: [...params, ...roundAt(epoch), ...runActive(epoch), ...(opts.unless?.params ?? [])],
          expectChanges: 1,
        },
        ...(opts.judged === undefined ? [] : [this.judgedRow(epoch, opts.judged)]),
        ...(opts.voidDesign === undefined
          ? []
          : [
              {
                sql: 'DELETE FROM round_designs WHERE task = ? AND generation = ? AND round = ?',
                params: [epoch.task, epoch.generation, opts.voidDesign.round],
              },
            ]),
        ...outbox.map(entry => this.insertOutbox(epoch, entry, startedAt)),
      ],
      { entity: 'round', id: epoch.task },
    );
    return written.ok;
  }

  /**
   * The judged round closes and the NEXT one opens, in one transaction (a crash leaves neither half): only while the identity
   * holds. The next round opens under the same spec digest. `outbox` is what the decision tells (the step back), stored in the same
   * transaction.
   */
  async advance(
    epoch: Epoch,
    at: number,
    outbox: readonly OutboxEntry[] = [],
    judged?: NeedMarks,
    recorded?: RecordedJudgement,
  ): Promise<boolean> {
    const written = await this.store.write(
      {
        caller: SELF_CALLER,
        requestId: `round-advance:${epoch.task}:${String(epoch.generation)}:${String(epoch.n)}:${String(epoch.rev)}`,
        payload: { epoch },
      },
      [
        {
          sql: `UPDATE rounds SET state = 'closed', ended_at = ?, rev = rev + 1 WHERE ${ROUND_AT} AND ${RUN_ACTIVE}`,
          params: [at, ...roundAt(epoch), ...runActive(epoch)],
          expectChanges: 1,
        },
        {
          sql: `INSERT INTO rounds (task, n, state, started_at, generation, spec_digest)
                  VALUES (?, ?, 'building', ?, ?, ?) ON CONFLICT (task, n) DO NOTHING`,
          params: [epoch.task, epoch.n + 1, at, epoch.generation, epoch.spec],
        },
        ...(judged === undefined ? [] : [this.judgedRow(epoch, judged)]),
        ...(recorded === undefined ? [] : [this.judgementRow(epoch, recorded, at)]),
        ...outbox.map(entry => this.insertOutbox(epoch, entry, at)),
      ],
      { entity: 'round', id: epoch.task },
    );
    return written.ok;
  }

  /** The judge's last "another round" of a generation (the newest round's), or `undefined`. One bounded read. */
  async lastJudgement(
    task: string,
    generation: number,
  ): Promise<(RecordedJudgement & { readonly round: number }) | undefined> {
    const row = unwrap(
      await this.db.read<{ round: number; head: string; reasons: string }>(
        `SELECT round, head_sha AS head, reasons FROM round_judgements WHERE task = ? AND generation = ? ORDER BY round DESC LIMIT 1`,
        [task, generation],
      ),
    )[0];
    return row === undefined
      ? undefined
      : { round: row.round, head: row.head, reasons: z.array(z.string()).parse(JSON.parse(row.reasons)) };
  }

  /**
   * The newest decision that ENDED the run generation (a trip, a pass or an end), read directly by task, generation and kind:
   * `outboxOf` is one bounded page of the task's oldest rows, which a long-lived task outgrows.
   */
  async decisionOf(task: string, generation: number): Promise<PendingEntry | undefined> {
    const row = unwrap(
      await this.db.read<OutboxRow>(
        `SELECT ${OUTBOX_COLUMNS} FROM round_outbox o JOIN round_runs p ON p.task = o.task
           WHERE o.task = ? AND o.generation = ? AND o.terminal = 1 AND (o.kind IN ('trip', 'pass') OR o.kind LIKE 'end:%')
           ORDER BY o.seq DESC LIMIT 1`,
        [task, generation],
      ),
    )[0];
    return row === undefined ? undefined : entryOf(row);
  }

  /**
   * THE DECISION. The run ends in `state`, every round of the generation still open closes, and what it tells is stored: all in
   * one transaction. With an `epoch` the decision is about THAT round and holds only while the identity does (a pass, a
   * judged trip); without one it is a decision of the run itself (a stop, a deadline, a trip found on a closed round).
   * `false` says the run was no longer active (somebody else decided first) or the identity moved: nothing is stored or told.
   */
  async decide(
    run: { readonly task: string; readonly generation: number },
    epoch: Epoch | undefined,
    outcome: {
      readonly state: 'passed' | 'completed' | 'stopped' | 'tripped';
      readonly reason: string;
      readonly at: number;
    },
    outbox: readonly OutboxEntry[],
  ): Promise<boolean> {
    const statements: Statement[] = [
      {
        sql: `UPDATE round_runs SET state = ?, reason = ?, ended_at = ? WHERE task = ? AND state = 'active' AND generation = ?`,
        params: [outcome.state, outcome.reason, outcome.at, run.task, run.generation],
        expectChanges: 1,
      },
      ...(epoch === undefined
        ? []
        : [
            {
              sql: `UPDATE rounds SET state = 'closed', ended_at = ?, rev = rev + 1 WHERE ${ROUND_AT}`,
              params: [outcome.at, ...roundAt(epoch)],
              expectChanges: 1,
            },
          ]),
      {
        sql: `UPDATE rounds SET state = 'closed', ended_at = ?, rev = rev + 1
                WHERE task = ? AND generation = ? AND state != 'closed'`,
        params: [outcome.at, run.task, run.generation],
      },
      ...outbox.map(entry => this.insertOutbox(run, entry, outcome.at, true)),
    ];
    const written = await this.store.write(
      {
        caller: SELF_CALLER,
        requestId: `run-end:${run.task}:${String(run.generation)}`,
        payload: { task: run.task, generation: run.generation },
      },
      statements,
      { entity: 'round', id: run.task },
    );
    // A replay of this generation's ending is somebody else's ending (a stop racing a pass): not ours.
    return written.ok && !written.value.replayed;
  }

  /** What the judge decided when it sent the task to another round: the head it judged and its reasons. */
  private judgementRow(epoch: Epoch, recorded: RecordedJudgement, at: number): Statement {
    return {
      sql: `INSERT INTO round_judgements (task, generation, round, head_sha, reasons, judged_at) VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT (task, generation, round) DO UPDATE SET head_sha = excluded.head_sha, reasons = excluded.reasons, judged_at = excluded.judged_at`,
      params: [epoch.task, epoch.generation, epoch.n, recorded.head, JSON.stringify(recorded.reasons), at],
    };
  }

  /** The snapshot of what the judge saw open at a CHANGES verdict, kept per round (a round judged again replaces it). */
  private judgedRow(epoch: Epoch, needs: NeedMarks): Statement {
    return {
      sql: `INSERT INTO round_judged (task, generation, round, needs) VALUES (?, ?, ?, ?)
              ON CONFLICT (task, generation, round) DO UPDATE SET needs = excluded.needs`,
      params: [epoch.task, epoch.generation, epoch.n, JSON.stringify(needs)],
    };
  }

  // ── the open-needs view ─────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * Stores what the dampener's grouping says of the run's open needs (`need_view`), replacing the last view, only while the run is
   * active at its generation. A verdict addresses a need of THIS view and closes it with the findings stored as merged into it.
   * Each write is its own request (a view that comes back to an earlier one must still land).
   */
  async noteNeeds(
    run: { readonly task: string; readonly generation: number },
    view: readonly { readonly id: string; readonly mergedInto: string | null }[],
  ): Promise<void> {
    await this.store.writeSelf(
      `need-view:${run.task}:${String(run.generation)}:${crypto.randomUUID()}`,
      { task: run.task, generation: run.generation },
      [
        { sql: `DELETE FROM need_view WHERE task = ? AND ${RUN_ACTIVE}`, params: [run.task, ...runActive(run)] },
        {
          sql: `INSERT INTO need_view (task, finding_id, merged_into)
                  SELECT ?, json_extract(value, '$.id'), json_extract(value, '$.mergedInto') FROM json_each(?) WHERE ${RUN_ACTIVE}`,
          params: [run.task, JSON.stringify(view), ...runActive(run)],
        },
      ],
      { entity: 'round', id: run.task },
    );
  }

  // ── start intents and roles ─────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * Every start seat of a round, oldest first, WITHOUT the prompts: a prompt can be long, and no read that only needs to know
   * who started where may be refused (or wedge a round) because of how much a prompt says. `promptOf` reads the one it launches.
   */
  async starts(task: string, round: number): Promise<readonly StartSeat[]> {
    return unwrap(
      await this.db.page<StartSeat>(
        `SELECT task, round, slot, visit, generation, role, request_id AS requestId, runtime, title,
                base_sha AS baseSha, ferret FROM round_starts WHERE task = ? AND round = ? ORDER BY created_at, visit, slot LIMIT 200`,
        [task, round],
      ),
    );
  }

  /** The prompt a saved seat was written with (one row), for the launch of that seat. */
  async promptOf(seat: Pick<StartSeat, 'task' | 'round' | 'slot' | 'visit'>): Promise<string | undefined> {
    return unwrap(
      await this.db.read<{ prompt: string }>(
        'SELECT prompt FROM round_starts WHERE task = ? AND round = ? AND slot = ? AND visit = ?',
        [seat.task, seat.round, seat.slot, seat.visit],
      ),
    )[0]?.prompt;
  }

  /**
   * Writes a start intent (and its baseline) before the launch, only while the identity holds. A second write of the same seat
   * keeps the FIRST row: the baseline is never replaced. `false` says the identity did not hold.
   */
  async intend(
    epoch: Epoch,
    intent: Omit<StartIntent, 'ferret' | 'generation' | 'task' | 'round'>,
    at: number,
  ): Promise<boolean> {
    const written = await this.store.write(
      {
        caller: SELF_CALLER,
        requestId: `start-intent:${intent.requestId}:${String(epoch.generation)}`,
        payload: { requestId: intent.requestId },
      },
      [
        {
          sql: `INSERT INTO round_starts (task, round, slot, visit, generation, role, request_id, runtime, title, prompt, base_sha, created_at)
                  SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${RUN_ACTIVE} AND EXISTS (SELECT 1 FROM rounds WHERE ${ROUND_AT})
                  ON CONFLICT (task, round, slot, visit) DO NOTHING`,
          params: [
            epoch.task,
            epoch.n,
            intent.slot,
            intent.visit,
            epoch.generation,
            intent.role,
            intent.requestId,
            intent.runtime,
            intent.title,
            intent.prompt,
            intent.baseSha,
            at,
            ...runActive(epoch),
            ...roundAt(epoch),
          ],
          expectChanges: 1,
        },
      ],
      { entity: 'round', id: epoch.task },
    );
    return written.ok;
  }

  /**
   * The seat's launch failed and its request id is used up (`over`): the SAME seat goes on under `next`, in ONE guarded write: still this run's
   * generation, the round open, no ferret recorded, and the id still the old one. `false` says one of those did not hold (a stop, a newer run,
   * a seat that was launched in the meantime): nothing is started.
   */
  async startAgain(
    seat: Pick<StartSeat, 'task' | 'round' | 'slot' | 'visit' | 'generation' | 'requestId'>,
    next: string,
  ): Promise<boolean> {
    const open = `${RUN_ACTIVE} AND EXISTS (SELECT 1 FROM rounds WHERE task = ? AND n = ? AND generation = ? AND state != 'closed')`;
    const written = await this.store.write(
      {
        caller: SELF_CALLER,
        requestId: `start-again:${next}:${String(seat.generation)}`,
        payload: { from: seat.requestId, to: next },
      },
      [
        {
          sql: `UPDATE round_starts SET request_id = ? WHERE task = ? AND round = ? AND slot = ? AND visit = ? AND request_id = ? AND ferret IS NULL AND ${open}`,
          params: [
            next,
            seat.task,
            seat.round,
            seat.slot,
            seat.visit,
            seat.requestId,
            seat.task,
            seat.generation,
            seat.task,
            seat.round,
            seat.generation,
          ],
          expectChanges: 1,
        },
      ],
      { entity: 'round', id: seat.task },
    );
    return written.ok;
  }

  /**
   * The launch landed: the intent names its ferret and the role is recorded, in one transaction, only while the run is still
   * active at its generation and the round is not closed. `false` says it was not (the caller stops the ferret it started,
   * which nothing else knows).
   */
  async launched(
    intent: StartSeat,
    ferret: string,
    lead: string,
    at: number,
    /** For a design reviewer: the ONE time limit of its review, stored with its seat. */
    deadline?: number,
  ): Promise<boolean> {
    const open = `${RUN_ACTIVE} AND EXISTS (SELECT 1 FROM rounds WHERE task = ? AND n = ? AND generation = ? AND state != 'closed')`;
    const where = [intent.task, intent.generation, intent.task, intent.round, intent.generation];
    const written = await this.store.write(
      {
        caller: SELF_CALLER,
        requestId: `role:${intent.requestId}:${String(intent.generation)}`,
        payload: { requestId: intent.requestId, ferret },
      },
      [
        {
          sql: `UPDATE round_starts SET ferret = ? WHERE task = ? AND round = ? AND slot = ? AND visit = ? AND ferret IS NULL AND ${open}`,
          params: [ferret, intent.task, intent.round, intent.slot, intent.visit, ...where],
          expectChanges: 1,
        },
        {
          sql: `INSERT INTO round_roles (task, round, ferret, role, lead, started_at, generation, slot, visit)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (task, round, ferret) DO NOTHING`,
          params: [
            intent.task,
            intent.round,
            ferret,
            intent.role,
            lead,
            at,
            intent.generation,
            intent.slot,
            intent.visit,
          ],
          expectChanges: 1,
        },
        ...(deadline === undefined
          ? []
          : [
              {
                sql: `UPDATE round_designs SET deadline = ? WHERE task = ? AND generation = ? AND deadline IS NULL`,
                params: [deadline, intent.task, intent.generation],
              },
            ]),
      ],
      { entity: 'round', id: intent.task },
    );
    return written.ok;
  }

  // ── the outbox ───────────────────────────────────────────────────────────────────────────────────────────────────────────

  private insertOutbox(
    identity: Pick<Epoch, 'task' | 'generation'>,
    entry: OutboxEntry,
    at: number,
    anyRound = false,
  ): Statement {
    return {
      sql: `INSERT INTO round_outbox (task, generation, round, visit, kind, terminal, recipient, message, created_at)
              SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${anyRound ? '1' : RUN_ACTIVE}
              ON CONFLICT (task, generation, round, visit, kind) DO NOTHING`,
      params: [
        identity.task,
        identity.generation,
        entry.round,
        entry.visit,
        entry.kind,
        entry.terminal ? 1 : 0,
        entry.recipient,
        JSON.stringify(entry.message),
        at,
        ...(anyRound ? [] : runActive(identity)),
      ],
    };
  }

  /**
   * Tells something about a visit of a round that is still open (a wait, a refusal): stored only while the run is active at its
   * generation and the round is still at that visit, so a line about a head that is gone is never written. Once per key.
   */
  async enqueue(
    run: { readonly task: string; readonly generation: number },
    entry: OutboxEntry,
    at: number,
  ): Promise<void> {
    await this.store.writeSelf(
      `outbox:${run.task}:${String(run.generation)}:${String(entry.round)}:${String(entry.visit)}:${entry.kind}`,
      { task: run.task, generation: run.generation, key: [entry.round, entry.visit, entry.kind] },
      [
        {
          sql: `INSERT INTO round_outbox (task, generation, round, visit, kind, terminal, recipient, message, created_at)
                  SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
                    WHERE ${RUN_ACTIVE}
                      AND EXISTS (SELECT 1 FROM rounds WHERE task = ? AND n = ? AND generation = ? AND visit = ? AND state != 'closed')
                  ON CONFLICT (task, generation, round, visit, kind) DO NOTHING`,
          params: [
            run.task,
            run.generation,
            entry.round,
            entry.visit,
            entry.kind,
            entry.terminal ? 1 : 0,
            entry.recipient,
            JSON.stringify(entry.message),
            at,
            ...runActive(run),
            run.task,
            entry.round,
            run.generation,
            entry.visit,
          ],
        },
      ],
      { entity: 'round', id: run.task },
    );
  }

  /** What is still owed, oldest first. */
  async pending(): Promise<readonly PendingEntry[]> {
    const rows = unwrap(
      await this.db.page<OutboxRow>(
        `SELECT ${OUTBOX_COLUMNS} FROM round_outbox o JOIN round_runs p ON p.task = o.task WHERE o.done = 0 ORDER BY o.seq LIMIT ?`,
        [PENDING_PAGE],
      ),
    );
    return rows.map(entryOf);
  }

  /** Records one part of a row as done (or a refused try, or the row's end). Idempotent: each call is its own request. */
  async progress(
    entry: Pick<PendingEntry, 'seq' | 'tries'>,
    part:
      | { readonly built: string }
      | { readonly noted: true }
      | { readonly sent: true }
      | { readonly tried: true }
      | { readonly done: true }
      | { readonly voided: string },
  ): Promise<void> {
    const [column, value] =
      'built' in part
        ? ['built = ?', part.built]
        : 'noted' in part
          ? ['noted = 1', undefined]
          : 'sent' in part
            ? ['sent = 1', undefined]
            : 'tried' in part
              ? ['tries = tries + 1', undefined]
              : 'done' in part
                ? ['done = 1', undefined]
                : ['done = 1, voided = ?', part.voided];
    await this.store.writeSelf(
      `outbox-progress:${String(entry.seq)}:${String(entry.tries)}:${Object.keys(part)[0] ?? ''}`,
      { seq: entry.seq },
      [
        {
          sql: `UPDATE round_outbox SET ${column} WHERE seq = ?`,
          params: [...(value === undefined ? [] : [value]), entry.seq],
        },
      ],
      { entity: 'round', id: String(entry.seq) },
    );
  }

  /** Every outbox row of a task (done or not), oldest first: what a reader and a test see. */
  async outboxOf(
    task: string,
  ): Promise<readonly (PendingEntry & { readonly done: boolean; readonly voided: string | null })[]> {
    const rows = unwrap(
      await this.db.page<OutboxRow & { readonly done: number; readonly voided: string | null }>(
        `SELECT ${OUTBOX_COLUMNS}, o.done AS done, o.voided AS voided FROM round_outbox o JOIN round_runs p ON p.task = o.task
           WHERE o.task = ? ORDER BY o.seq LIMIT 500`,
        [task],
      ),
    );
    return rows.map(row => ({ ...entryOf(row), done: row.done === 1, voided: row.voided }));
  }
}

const entryOf = (row: OutboxRow): PendingEntry => ({
  seq: row.seq,
  task: row.task,
  generation: row.generation,
  round: row.round,
  visit: row.visit,
  kind: row.kind,
  terminal: row.terminal === 1,
  recipient: row.recipient,
  message: OutboxMessageSchema.parse(JSON.parse(row.message)),
  built: row.built,
  noted: row.noted === 1,
  sent: row.sent === 1,
  tries: row.tries,
  createdAt: row.createdAt,
  lead: row.lead,
  runState: row.runState,
  runGeneration: row.runGeneration,
});
