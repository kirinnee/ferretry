/**
 * The round store (E9): typed reads and writes over the loops worker-db for rounds, findings, verdicts and rulings.
 *
 * READS. The worker refuses a page over 256 KiB of JSON, and a finding or a ruling can hold ~100 KiB of text, so a list of them is
 * never one read. Each is read in KEYSET pages (by `seq`) whose size is worked out from the bytes the rows really hold: a page is
 * cut so the worst way the worker can encode it (twice the stored text, because the row is JSON inside JSON, plus a fixed cost
 * per row) stays under the cap, and a single row is always taken alone if it must be. A list is read to its END: there is no
 * silent cap on any of them (an issue list that stopped at 500 would hide an open issue from the reviewer).
 *
 * WRITES. Each is one `mutate` (a request stamp, guarded statements), so a retry with the same request id answers the first
 * answer, the same id with anything else is a conflict, and a write that a guard refuses changes nothing. A write answers IDS
 * (a receipt), never the bodies it stored: a batch of 25 maximal findings is far more than a worker will hand back.
 *
 * The ENGINE's facts are minted here, in the insert itself: a finding's `id` and a new issue's id are allocated by the database
 * (`fnd-12`, `iss-3`), never by a reviewer and never by a read-then-write.
 */
import { ApiError } from '@ferretry/kernel/contract';
import { DB_LIMITS, requestDigest, SELF_CALLER, type Statement, type WorkerDb } from '@ferretry/kernel/worker-db';
import { err, ok, type Result } from '@ferretry/std';
import { z } from 'zod';
import {
  type Evidence,
  type Finding,
  FindingSchema,
  type FindingSubmission,
  MAX_FINDINGS_PER_ROUND,
  MAX_FINDINGS_PER_SUBMISSION,
  type RoundRole,
  type RoundState,
  type Ruling,
  RulingSchema,
  RulingWordsSchema,
  type VerdictRow,
  type Address,
  type VerdictAt,
} from '../../contract/index.ts';
import { type RulingRequest, buildRuling } from './ruling.ts';
import { type LoopsStore, LoopsStoreError, type WriteRefusal, unwrap } from './store.ts';
import { DesignStore } from './rounds/design-store.ts';

export interface RoundRecord {
  readonly task: string;
  readonly n: number;
  /** The head under review; while the round is `building`, the head its worker STARTED from (the baseline a new commit is measured against). */
  readonly headSha: string | null;
  readonly state: RoundState;
  readonly startedAt: number;
  readonly endedAt: number | null;
  readonly missed: boolean;
  /** How many writes this row has taken: a guarded write names the one it read (compare and swap). */
  readonly rev: number;
  /** The run generation that made this round: a run never reads another generation's rounds. */
  readonly generation: number;
  /** The digest of the approved spec the round opened under; a different digest voids the round. */
  readonly specDigest: string | null;
  /** How many checkpoints the round has taken (0 before the first): a head visited twice is two visits. */
  readonly visit: number;
  readonly checkpoint: unknown;
}

export interface RoleRecord {
  readonly task: string;
  readonly round: number;
  readonly ferret: string;
  readonly role: RoundRole;
  readonly lead: string;
  readonly startedAt: number;
  /** When the runner saw this role's ferret no longer live; `null` while it may still be. */
  readonly endedAt?: number | null;
  /** The run generation that started it. */
  readonly generation?: number;
  /** Which seat of the round it fills (`worker`, `reviewer-0`, ...), and the checkpoint visit it was started for. */
  readonly slot?: string;
  readonly visit?: number;
}

/** What may change on a round row. Only the keys named are written. */
export interface RoundPatch {
  readonly headSha?: string;
  readonly state?: RoundState;
  readonly endedAt?: number;
  readonly missed?: boolean;
  readonly visit?: number;
  readonly checkpoint?: unknown;
}

/** What a finding write answers for each finding: the engine's two ids, nothing of the words. */
export interface FindingReceipt {
  readonly id: string;
  readonly issue: string;
}

/**
 * Where a request landed, as the request row keeps it: the task and round, and (for findings) the id of the ONE write that stored
 * its rows. Both the first answer and every retry are read from this record, never rebuilt from what the round looks like now.
 */
export interface Landed {
  readonly task: string;
  readonly round: number;
  readonly write?: string;
}

const LandedSchema = z.strictObject({
  task: z.string().min(1),
  round: z.number().int().min(1),
  write: z.string().min(1).optional(),
});

/** A round as the reviewer-facing writes need it: where it stands, never its checkpoint (which can be large). */
export type RoundMeta = Omit<RoundRecord, 'checkpoint'>;

/**
 * The most a checkpoint may weigh, as the JSON text the row stores. It is read on every `round show`, on the worker's one-row
 * read (1 MiB) and then sent whole in the answer, so it is bounded where it is written: a log that does not fit is the runner's
 * to cut, not a row that makes the round unreadable.
 */
export const MAX_CHECKPOINT_BYTES = 128 * 1024;

/**
 * A page of long text may carry at most this many bytes of rows as the worker encodes them. The cap is the worker's
 * (`DB_LIMITS.pageCapBytes`); the slack covers the array's own punctuation.
 */
const PAGE_BUDGET = DB_LIMITS.pageCapBytes - 16 * 1024;
/**
 * A page of an ANSWER may weigh at most this many bytes as the session carries it. One stored byte can grow to seven on the wire:
 * a control character is one raw byte (or six in stored JSON) and is sent as \\u0000 inside a string inside a string, which is
 * seven; a quote is sent as four. The cost of a row is `WIRE_FACTOR × stored bytes + WIRE_OVERHEAD`, so the worst row still
 * counts for what it will weigh. A list is cut at this budget (the rest is a cursor away), and the session's whole answer limit
 * (32 MiB) holds with room for the two lists a `round show` answers and everything around them.
 */
const WIRE_FACTOR = 7;
const WIRE_OVERHEAD = 1024;
const ANSWER_PAGE_BYTES = 8 * 1024 * 1024;

/** One page of a long list: its rows, and the cursor of the next page (`null` when this one reached the end). */
export interface Page<Row> {
  readonly rows: readonly Row[];
  readonly next: string | null;
}
/**
 * A stored row is JSON text inside a JSON row: each stored byte becomes at most two on the wire (a quote or a backslash is
 * escaped once more; a control character was six bytes stored and is seven sent), so `2 × stored + ROW_OVERHEAD` bounds a row.
 * The overhead covers the keys, the numbers and the short ids around the text.
 */
const ROW_OVERHEAD = 512;
/** How many (seq, bytes) pairs one sizing read takes (each is about 30 bytes of JSON). */
const SIZES_PAGE = 500;
/** Rows with no long text are read this many at a time (the biggest is under 200 bytes of JSON). */
const SMALL_PAGE = 500;
/** The most roles one read takes: a machine does not run more live loop ferrets than this. */
export const UNENDED_ROLES_MAX = 1000;

interface FindingRow {
  readonly seq: number;
  readonly id: string;
  readonly issue: string;
  readonly reviewer: string;
  readonly json: string;
}
interface RulingRow {
  readonly seq: number;
  readonly issue: string;
  readonly round: number;
  readonly ruledBy: string;
  readonly reason: string;
  readonly findingId: string;
  readonly evidenceSeen: string;
}
interface Sized {
  readonly seq: number;
  readonly bytes: number;
}

const findingOf = (row: FindingRow): Finding =>
  FindingSchema.parse({ ...(JSON.parse(row.json) as object), id: row.id, issue: row.issue, reviewer: row.reviewer });

const FINDING_COLUMNS = 'seq, id, issue, reviewer, json';
const RULING_COLUMNS =
  'seq, issue, round, ruled_by AS ruledBy, reason, finding_id AS findingId, evidence_seen AS evidenceSeen';

/** What a findings request IS, for its digest: the operation, the task and the whole normalised submission. */
export const findingsPayload = (task: string, sha: string, findings: readonly FindingSubmission[]) => ({
  op: 'findings',
  task,
  sha,
  findings,
});
/** What a verdict request IS, for its digest. */
export const verdictPayload = (task: string, verdict: VerdictRow, addresses: readonly Address[] = []) => ({
  op: 'verdict',
  task,
  sha: verdict.sha,
  verdict: verdict.verdict,
  ...(addresses.length === 0 ? {} : { addresses }),
});

/**
 * A closure of the findings `which` selects (one by id, or the ones stored as merged into it): each is closed by the verdict that was
 * just stored, only when it was recorded on an EARLIER visit than the verdict's. Params: outcome, round, reviewer, sha, task, id.
 */
const closeSql = (
  which: string,
): string => `INSERT INTO need_closures (task, finding_id, round, visit, reviewer, sha, outcome)
    SELECT f.task, f.id, v.round, v.visit, v.reviewer, v.sha, ?
      FROM findings f
      JOIN verdicts v ON v.task = f.task AND v.round = ? AND v.reviewer = ? AND v.sha = ?
     WHERE f.task = ? AND ${which}
       AND (f.round < v.round OR (f.round = v.round AND f.visit < v.visit))
    ON CONFLICT (task, finding_id) DO NOTHING`;

/**
 * Whole-table keyset read where a row is small: pages of `SMALL_PAGE` until one comes back short. `key` names the cursor the next
 * page continues after.
 */
const drain = async <Row, Cursor>(
  page: (after: Cursor | undefined) => Promise<readonly Row[]>,
  cursorOf: (row: Row) => Cursor,
): Promise<readonly Row[]> => {
  const out: Row[] = [];
  let after: Cursor | undefined;
  for (;;) {
    const rows = await page(after);
    out.push(...rows);
    const last = rows.at(-1);
    if (last === undefined || rows.length < SMALL_PAGE) return out;
    after = cursorOf(last);
  }
};

/** Whether any string in a JSON value, a member name included, is not well-formed Unicode. */
const holdsLoneSurrogate = (value: unknown): boolean =>
  typeof value === 'string'
    ? !value.isWellFormed()
    : Array.isArray(value)
      ? value.some(holdsLoneSurrogate)
      : typeof value === 'object' && value !== null
        ? Object.entries(value).some(([name, member]) => !name.isWellFormed() || holdsLoneSurrogate(member))
        : false;

export class RoundStore {
  constructor(
    private readonly store: LoopsStore,
    private readonly db: WorkerDb,
    /** How many bytes of an answer one page of a long list may take (a test makes it small). */
    private readonly pageBytes: number = ANSWER_PAGE_BYTES,
  ) {
    this.designs = new DesignStore(db);
  }

  /** What the design review of a run of the loop before this one said, for reading. */
  readonly designs: DesignStore;

  // ── paging rows of long text ────────────────────────────────────────────────────────────────────────────────────

  /**
   * The rows `named` (after `start`), read in worker reads cut to the bytes the rows really hold. `rows` reads the ones between
   * two seqs. The rows are append-only, so what `sizes` named is what `rows` finds.
   */
  private async readNamed<Row>(
    start: number,
    named: readonly Sized[],
    rows: (after: number, upTo: number, limit: number) => Promise<readonly Row[]>,
  ): Promise<readonly Row[]> {
    const out: Row[] = [];
    let from = start;
    let last = start;
    let count = 0;
    let spent = 0;
    const flush = async (): Promise<void> => {
      if (count > 0) out.push(...(await rows(from, last, count)));
      from = last;
      count = 0;
      spent = 0;
    };
    for (const row of named) {
      const cost = 2 * row.bytes + ROW_OVERHEAD;
      if (count > 0 && spent + cost > PAGE_BUDGET) await flush();
      spent += cost;
      count += 1;
      last = row.seq;
    }
    await flush();
    return out;
  }

  /** Every row of a keyset (by `seq`) to its END, `sizes` naming the rows after a seq with the bytes of their text. */
  private async drainByBytes<Row>(
    sizes: (after: number, limit: number) => Promise<readonly Sized[]>,
    rows: (after: number, upTo: number, limit: number) => Promise<readonly Row[]>,
  ): Promise<readonly Row[]> {
    const out: Row[] = [];
    let cursor = 0;
    for (;;) {
      const named = await sizes(cursor, SIZES_PAGE);
      out.push(...(await this.readNamed(cursor, named, rows)));
      const last = named.at(-1);
      if (last === undefined || named.length < SIZES_PAGE) return out;
      cursor = last.seq;
    }
  }

  /**
   * ONE PAGE of a keyset after `after`: as many rows as the answer's byte budget allows (at least one), by the worst way the
   * session can spell them (`WIRE_FACTOR`), and the cursor to continue from, or `null` when no row remains.
   */
  private async pageByBytes<Row>(
    after: number,
    sizes: (after: number, limit: number) => Promise<readonly Sized[]>,
    rows: (after: number, upTo: number, limit: number) => Promise<readonly Row[]>,
  ): Promise<Page<Row>> {
    const chosen: Sized[] = [];
    let cursor = after;
    let spent = 0;
    for (;;) {
      const named = await sizes(cursor, SIZES_PAGE);
      for (const row of named) {
        const cost = WIRE_FACTOR * row.bytes + WIRE_OVERHEAD;
        if (chosen.length > 0 && spent + cost > this.pageBytes)
          return { rows: await this.readNamed(after, chosen, rows), next: String((chosen.at(-1) as Sized).seq) };
        spent += cost;
        chosen.push(row);
      }
      const last = named.at(-1);
      if (last === undefined || named.length < SIZES_PAGE)
        return { rows: await this.readNamed(after, chosen, rows), next: null };
      cursor = last.seq;
    }
  }

  // ── rounds ──────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Starts round `n` of a task. Starting it again is a no-op: the first row stands. (The runner opens rounds through the ledger.) */
  async openRound(
    requestId: string,
    input: {
      readonly task: string;
      readonly n: number;
      readonly startedAt: number;
      readonly headSha?: string;
      readonly generation?: number;
      readonly specDigest?: string;
    },
  ): Promise<void> {
    await this.store.writeSelf(
      requestId,
      input,
      [
        {
          sql: `INSERT INTO rounds (task, n, head_sha, state, started_at, generation, spec_digest)
                  VALUES (?, ?, ?, 'building', ?, ?, ?) ON CONFLICT (task, n) DO NOTHING`,
          params: [
            input.task,
            input.n,
            input.headSha ?? null,
            input.startedAt,
            input.generation ?? 1,
            input.specDigest ?? null,
          ],
        },
      ],
      { entity: 'round', id: input.task },
    );
  }

  /**
   * Changes the named keys of a round, and counts the write in its `rev`. A round that is not there is left alone (the statement
   * matches no row). This is the caller's own write: the runner's writes are the ledger's, under its guard.
   */
  async updateRound(requestId: string, task: string, n: number, given: RoundPatch): Promise<void> {
    const { sets, params, patch } = roundSets(task, n, given);
    if (sets.length === 0) return;
    await this.store.write(
      { caller: SELF_CALLER, requestId, payload: { task, n, patch } },
      [
        {
          sql: `UPDATE rounds SET ${sets.join(', ')}, rev = rev + 1 WHERE task = ? AND n = ?`,
          params: [...params, task, n],
        },
      ],
      { entity: 'round', id: task },
    );
  }

  async round(task: string, n: number): Promise<RoundRecord | undefined> {
    const rows = unwrap(
      await this.db.read<RoundRecordRow>(`${ROUND_SELECT} WHERE task = ? AND n = ? LIMIT 1`, [task, n]),
    );
    return rows[0] === undefined ? undefined : roundOf(rows[0]);
  }

  /** The task's latest round WITHOUT its checkpoint: what a reviewer's write needs, and a read no checkpoint can break. */
  async latestRoundMeta(task: string): Promise<RoundMeta | undefined> {
    const rows = unwrap(
      await this.db.read<RoundMetaRow>(`${META_SELECT} WHERE task = ? ORDER BY n DESC LIMIT 1`, [task]),
    );
    return rows[0] === undefined ? undefined : { ...rows[0], missed: rows[0].missed === 1 };
  }

  async latestRound(task: string): Promise<RoundRecord | undefined> {
    const rows = unwrap(
      await this.db.read<RoundRecordRow>(`${ROUND_SELECT} WHERE task = ? ORDER BY n DESC LIMIT 1`, [task]),
    );
    return rows[0] === undefined ? undefined : roundOf(rows[0]);
  }

  /** Every round number of a task, oldest first. */
  async roundNumbers(task: string): Promise<readonly number[]> {
    const rows = await drain(
      async after =>
        unwrap(
          await this.db.page<{ n: number }>('SELECT n FROM rounds WHERE task = ? AND n > ? ORDER BY n LIMIT ?', [
            task,
            after ?? 0,
            SMALL_PAGE,
          ]),
        ),
      row => row.n,
    );
    return rows.map(row => row.n);
  }

  /**
   * The rounds one run generation made, oldest first, WITHOUT their checkpoints: a run judges only its own. A generation has at
   * most the round cap (5) and two missed rounds before the breaker ends it, so one page holds them all.
   */
  async roundsOf(task: string, generation: number): Promise<readonly RoundMeta[]> {
    const rows = unwrap(
      await this.db.page<RoundMetaRow>(`${META_SELECT} WHERE task = ? AND generation = ? ORDER BY n LIMIT 100`, [
        task,
        generation,
      ]),
    );
    return rows.map(row => ({ ...row, missed: row.missed === 1 }));
  }

  // ── roles: who the engine started, and under which lead ─────────────────────────────────────────────────────────

  /** Records a role (a ferret the engine started). The runner records its roles through the ledger, with its start intent. */
  async addRole(requestId: string, role: RoleRecord): Promise<void> {
    await this.store.writeSelf(
      requestId,
      role,
      [
        {
          sql: `INSERT INTO round_roles (task, round, ferret, role, lead, started_at, generation, slot, visit)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (task, round, ferret) DO NOTHING`,
          params: [
            role.task,
            role.round,
            role.ferret,
            role.role,
            role.lead,
            role.startedAt,
            role.generation ?? 1,
            role.slot ?? '',
            role.visit ?? 1,
          ],
        },
      ],
      { entity: 'round', id: role.task },
    );
  }

  /** Every role whose ferret was not yet seen ended, oldest first, with the project of the run it belongs to. */
  async unendedRoles(): Promise<readonly (RoleRecord & { readonly project: string; readonly open: number })[]> {
    return unwrap(
      await this.db.page<RoleRecord & { readonly project: string; readonly open: number }>(
        `SELECT r.task AS task, r.round AS round, r.ferret AS ferret, r.role AS role, r.lead AS lead,
                  r.started_at AS startedAt, r.generation AS generation, r.slot AS slot, r.visit AS visit, p.project AS project,
                  (d.ended_at IS NULL) AS open
             FROM round_roles r JOIN round_runs p ON p.task = r.task
             LEFT JOIN rounds d ON d.task = r.task AND d.n = r.round
             WHERE r.ended_at IS NULL ORDER BY r.started_at LIMIT ?`,
        [UNENDED_ROLES_MAX],
      ),
    );
  }

  /** The roles not crossed off yet whose run is over (or was followed by a newer one): nobody will start or wake them again. */
  async rolesOfEndedRuns(): Promise<readonly Pick<RoleRecord, 'task' | 'round' | 'ferret'>[]> {
    return unwrap(
      await this.db.page<Pick<RoleRecord, 'task' | 'round' | 'ferret'>>(
        `SELECT r.task AS task, r.round AS round, r.ferret AS ferret FROM round_roles r JOIN round_runs p ON p.task = r.task
             WHERE r.ended_at IS NULL AND (p.state != 'active' OR p.generation > r.generation) ORDER BY r.started_at LIMIT ?`,
        [UNENDED_ROLES_MAX],
      ),
    );
  }

  /** Marks a role's ferret as seen no longer live, once: nobody counts it any more. */
  async roleEnded(task: string, round: number, ferret: string, at: number): Promise<void> {
    await this.store.writeSelf(
      `role-ended:${task}:${String(round)}:${ferret}`,
      { task, round, ferret },
      [
        {
          sql: 'UPDATE round_roles SET ended_at = ? WHERE task = ? AND round = ? AND ferret = ? AND ended_at IS NULL',
          params: [at, task, round, ferret],
        },
      ],
      { entity: 'round', id: task },
    );
  }

  /** Whether a run that is ACTIVE now names the ferret as one of its roles (a member, never a lead, never a role of a finished run). */
  async isActiveMember(ferret: string): Promise<boolean> {
    const rows = unwrap(
      await this.db.read<{ n: number }>(
        `SELECT 1 AS n FROM round_roles r JOIN round_runs p ON p.task = r.task AND p.generation = r.generation
           WHERE r.ferret = ? AND p.state = 'active' LIMIT 1`,
        [ferret],
      ),
    );
    return rows.length > 0;
  }

  async roleOf(task: string, round: number, ferret: string): Promise<RoleRecord | undefined> {
    const rows = unwrap(
      await this.db.read<RoleRecord>(
        `SELECT task, round, ferret, role, lead, started_at AS startedAt, generation, slot, visit FROM round_roles
           WHERE task = ? AND round = ? AND ferret = ? LIMIT 1`,
        [task, round, ferret],
      ),
    );
    return rows[0];
  }

  /** Every role of a round, in the order the ferrets were started. */
  async roles(task: string, round: number): Promise<readonly RoleRecord[]> {
    const rows = await drain(
      async after =>
        unwrap(
          await this.db.page<RoleRecord>(
            `SELECT task, round, ferret, role, lead, started_at AS startedAt, generation, slot, visit FROM round_roles
               WHERE task = ? AND round = ? AND ferret > ? ORDER BY ferret LIMIT ?`,
            [task, round, after ?? '', SMALL_PAGE],
          ),
        ),
      row => row.ferret,
    );
    return [...rows].sort((a, b) => a.startedAt - b.startedAt || (a.ferret < b.ferret ? -1 : 1));
  }

  // ── issues and findings ─────────────────────────────────────────────────────────────────────────────────────────

  /** EVERY issue of a task, oldest first: the list a reviewer is handed to pick "the same problem again" from. */
  async issues(task: string): Promise<readonly { readonly id: string; readonly firstRound: number }[]> {
    const rows = await drain(
      async after =>
        unwrap(
          await this.db.page<{ seq: number; id: string; firstRound: number }>(
            'SELECT seq, id, first_round AS firstRound FROM issues WHERE task = ? AND seq > ? ORDER BY seq LIMIT ?',
            [task, after ?? 0, SMALL_PAGE],
          ),
        ),
      row => row.seq,
    );
    return rows.map(({ id, firstRound }) => ({ id, firstRound }));
  }

  async hasIssue(task: string, id: string): Promise<boolean> {
    return (
      unwrap(
        await this.db.read<{ one: number }>('SELECT 1 AS one FROM issues WHERE id = ? AND task = ? LIMIT 1', [
          id,
          task,
        ]),
      ).length > 0
    );
  }

  /**
   * The request a caller already made under this id, if any. The request row's digest is the identity: the same id with the same
   * payload is a RETRY (answered with where it first landed, however the round has moved since) and the same id with anything
   * else is a `conflict`. This is the store's own check, the one `mutate` makes, made BEFORE the round's state is looked at.
   */
  async replayOf(caller: string, requestId: string, payload: unknown): Promise<Landed | undefined> {
    const seen = unwrap(
      await this.db.read<{ digest: string; result: string }>(
        'SELECT digest, result FROM requests WHERE caller = ? AND request_id = ? LIMIT 1',
        [caller, requestId],
      ),
    )[0];
    if (seen === undefined) return undefined;
    const landed = LandedSchema.safeParse(safeJson(seen.result));
    if (seen.digest !== requestDigest(payload) || !landed.success)
      throw new LoopsStoreError({ kind: 'conflict', caller, requestId });
    return landed.data;
  }

  /**
   * One transaction: each finding gets an id the database allocates, and an issue the reviewer named (which must be this task's)
   * or a NEW one minted in the same transaction. Every insert is guarded on the round still being the task's LATEST round and
   * still `reviewing`, and on its room, so a submission that raced the end of the review (or a full round, or an issue that is
   * not the task's) is stale: it rolls back whole, new issues included.
   */
  async submitFindings(
    stamp: { readonly caller: string; readonly requestId: string },
    input: {
      readonly task: string;
      readonly round: number;
      /** The commit the reviewer read: the round's head must still be it, inside the transaction. */
      readonly sha: string;
      readonly findings: readonly FindingSubmission[];
    },
  ): Promise<Result<Landed, WriteRefusal>> {
    const { task, round, sha } = input;
    const reviewer = stamp.caller;
    // The ONE id of this write: its rows carry it and its request record keeps it, so the receipt is these rows and no others.
    const write = crypto.randomUUID();
    const room = `(SELECT count(*) FROM findings WHERE task = ? AND round = ?) < ?`;
    const reviewing = `EXISTS (SELECT 1 FROM rounds WHERE task = ? AND n = ? AND state = 'reviewing' AND head_sha = ?
                                 AND n = (SELECT max(n) FROM rounds WHERE task = ?))`;
    // The VISIT the round is on when the finding lands: a finding is about a visit of the round, as well as a commit.
    const visitOf = `(SELECT visit FROM rounds WHERE task = ? AND n = ?)`;
    const statements: Statement[] = input.findings.flatMap((finding): Statement[] => {
      const { issue, ...words } = finding;
      const json = JSON.stringify(words);
      const common = [reviewer, finding.lens, write, json, sha] as const;
      const guard = [task, round, MAX_FINDINGS_PER_ROUND, task, round, sha, task] as const;
      if (issue !== undefined)
        return [
          {
            sql: `INSERT INTO findings (task, round, issue, reviewer, lens, write_id, json, sha, visit)
                    SELECT ?, ?, id, ?, ?, ?, ?, ?, ${visitOf}
                      FROM issues WHERE id = ? AND task = ? AND ${room} AND ${reviewing}`,
            params: [task, round, ...common, task, round, issue, task, ...guard],
            expectChanges: 1,
          },
        ];
      return [
        {
          sql: `INSERT INTO issues (task, first_round) SELECT ?, ? WHERE ${reviewing}`,
          params: [task, round, task, round, sha, task],
          expectChanges: 1,
        },
        {
          sql: `INSERT INTO findings (task, round, issue, reviewer, lens, write_id, json, sha, visit)
                  SELECT ?, ?, id, ?, ?, ?, ?, ?, ${visitOf}
                    FROM issues WHERE seq = (SELECT max(seq) FROM issues)
                    AND ${room} AND ${reviewing}`,
          params: [task, round, ...common, task, round, ...guard],
          expectChanges: 1,
        },
      ];
    });
    return await this.landed(
      await this.store.write(
        {
          caller: reviewer,
          requestId: stamp.requestId,
          payload: findingsPayload(task, sha, input.findings),
          result: JSON.stringify({ task, round, write }),
        },
        statements,
        { entity: 'round', id: task },
      ),
    );
  }

  /**
   * What a write answers, read from the request record the worker kept: this call's own record when it wrote, the FIRST call's
   * when it lost a race to the same request (the worker replays its stored result), so a request is answered by where it landed
   * and never by where this call looked.
   */
  private async landed(written: Awaited<ReturnType<LoopsStore['write']>>): Promise<Result<Landed, WriteRefusal>> {
    if (!written.ok) return written;
    const landed = LandedSchema.safeParse(safeJson(written.value.result));
    if (!landed.success) throw new LoopsStoreError({ kind: 'failed', message: 'a round request has no stored result' });
    return ok(landed.data);
  }

  /** The ids a write gave its findings, in the order they were sent (a receipt: never the words, and only this write's rows). */
  async receiptOf(landed: Landed): Promise<readonly FindingReceipt[]> {
    if (landed.write === undefined) return [];
    return unwrap(
      await this.db.page<FindingReceipt>('SELECT id, issue FROM findings WHERE write_id = ? ORDER BY seq LIMIT ?', [
        landed.write,
        MAX_FINDINGS_PER_SUBMISSION,
      ]),
    );
  }

  /**
   * A round's findings in the order they were raised, to the last one. `onHead` keeps only the ones raised while the round's head
   * was that commit (a finding is about the head it was raised on: the judge counts only the current head's).
   */
  async findings(task: string, round: number, onHead?: string): Promise<readonly Finding[]> {
    const rows = await this.drainByBytes<FindingRow>(
      async (after, limit) => await this.findingSizes(task, round, after, limit, onHead),
      async (after, upTo, limit) => await this.findingRows(task, round, after, upTo, limit, onHead),
    );
    return rows.map(findingOf);
  }

  /** One page of a round's findings after the cursor (a `seq`; `0` is the start), cut to the answer's byte budget. */
  async findingsPage(task: string, round: number, after: number): Promise<Page<Finding>> {
    const page = await this.pageByBytes<FindingRow>(
      after,
      async (from, limit) => await this.findingSizes(task, round, from, limit),
      async (from, upTo, limit) => await this.findingRows(task, round, from, upTo, limit),
    );
    return { rows: page.rows.map(findingOf), next: page.next };
  }

  private async findingSizes(
    task: string,
    round: number,
    after: number,
    limit: number,
    onHead?: string,
  ): Promise<readonly Sized[]> {
    return unwrap(
      await this.db.page<Sized>(
        `SELECT seq, octet_length(json) + octet_length(json_quote(reviewer)) + octet_length(json_quote(issue)) AS bytes FROM findings
           WHERE task = ? AND round = ? AND seq > ? AND (? IS NULL OR sha = ?) ORDER BY seq LIMIT ?`,
        [task, round, after, onHead ?? null, onHead ?? null, limit],
      ),
    );
  }

  private async findingRows(
    task: string,
    round: number,
    after: number,
    upTo: number,
    limit: number,
    onHead?: string,
  ): Promise<readonly FindingRow[]> {
    return unwrap(
      await this.db.page<FindingRow>(
        `SELECT ${FINDING_COLUMNS} FROM findings WHERE task = ? AND round = ? AND seq > ? AND seq <= ?
           AND (? IS NULL OR sha = ?) ORDER BY seq LIMIT ?`,
        [task, round, after, upTo, onHead ?? null, onHead ?? null, limit],
      ),
    );
  }

  /** One finding by its id, whichever round raised it. */
  async finding(task: string, id: string): Promise<Finding | undefined> {
    const rows = unwrap(
      await this.db.read<FindingRow>(`SELECT ${FINDING_COLUMNS} FROM findings WHERE id = ? AND task = ? LIMIT 1`, [
        id,
        task,
      ]),
    );
    return rows[0] === undefined ? undefined : findingOf(rows[0]);
  }

  /** The issue a finding is about, or `undefined` when it is not this task's. */
  async findingIssue(task: string, id: string): Promise<string | undefined> {
    return unwrap(
      await this.db.read<{ readonly issue: string }>('SELECT issue FROM findings WHERE id = ? AND task = ? LIMIT 1', [
        id,
        task,
      ]),
    )[0]?.issue;
  }

  /**
   * The OPEN findings raised under an issue of this task other than `except`, in the order raised: what a ruling on the issue
   * weighs. A closed (fixed or addressed) finding is not one: a regression of it must open again. Read by bytes (the drain the
   * other long lists use), so an issue holding the most findings of the largest size still reads.
   */
  async siblingsOfIssue(task: string, issue: string, except: string): Promise<readonly Finding[]> {
    const open = `task = ? AND issue = ? AND id <> ? AND id NOT IN (SELECT finding_id FROM need_closures WHERE task = ?)`;
    const rows = await this.drainByBytes<FindingRow>(
      async (after, limit) =>
        unwrap(
          await this.db.page<Sized>(
            `SELECT seq, octet_length(json) + octet_length(json_quote(reviewer)) + octet_length(json_quote(issue)) AS bytes FROM findings
               WHERE ${open} AND seq > ? ORDER BY seq LIMIT ?`,
            [task, issue, except, task, after, limit],
          ),
        ),
      async (after, upTo, limit) =>
        unwrap(
          await this.db.page<FindingRow>(
            `SELECT ${FINDING_COLUMNS} FROM findings WHERE ${open} AND seq > ? AND seq <= ? ORDER BY seq LIMIT ?`,
            [task, issue, except, task, after, upTo, limit],
          ),
        ),
    );
    return rows.map(findingOf);
  }

  /** The latest finding raised under an issue of this task (what a ruling on the issue is built from), or `undefined`. */
  async latestFindingOf(task: string, issue: string): Promise<string | undefined> {
    return unwrap(
      await this.db.read<{ readonly id: string }>(
        'SELECT id FROM findings WHERE task = ? AND issue = ? ORDER BY seq DESC LIMIT 1',
        [task, issue],
      ),
    )[0]?.id;
  }

  // ── verdicts ────────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * A reviewer's verdict on one commit. ONE statement, guarded in the transaction: the round must still be the task's LATEST and
   * still `reviewing`, and the commit must be its head now. It inserts the verdict, or (the reviewer already gave this very word
   * on this commit) changes nothing yet still counts as done, so EVERY successful request stamps its request row and an exact retry
   * of any of them answers the stored round. A different word on a commit is final: the statement matches nothing and the write
   * is refused, leaving no row and no stamp.
   */
  async recordVerdict(
    stamp: { readonly caller: string; readonly requestId: string },
    input: {
      readonly task: string;
      readonly round: number;
      readonly verdict: VerdictRow;
      /** The open needs this verdict addresses (each closes that finding, and the findings stored as merged into it, for good). */
      readonly addresses?: readonly Address[];
    },
  ): Promise<Result<Landed, WriteRefusal>> {
    const { task, round, verdict } = input;
    const addresses = input.addresses ?? [];
    return await this.landed(
      await this.store.write(
        {
          caller: stamp.caller,
          requestId: stamp.requestId,
          payload: verdictPayload(task, verdict, addresses),
          result: JSON.stringify({ task, round }),
        },
        [
          // A verdict is bound to the VISIT it is given on. The same commit visited again (A, B, A) is a new visit, so the
          // reviewer speaks again: its word (whichever it is) replaces the old visit's. On the SAME visit another word is final.
          {
            sql: `INSERT INTO verdicts (task, round, reviewer, sha, verdict, visit)
                    SELECT ?, ?, ?, ?, ?, visit FROM rounds
                      WHERE task = ? AND n = ? AND state = 'reviewing' AND head_sha = ?
                        AND n = (SELECT max(n) FROM rounds WHERE task = ?)
                    ON CONFLICT (task, round, reviewer, sha) DO UPDATE SET verdict = excluded.verdict, visit = excluded.visit
                      WHERE verdicts.visit < excluded.visit OR verdicts.verdict = excluded.verdict`,
            params: [task, round, verdict.reviewer, verdict.sha, verdict.verdict, task, round, verdict.sha, task],
            expectChanges: 1,
          },
          // Each need addressed is closed BY ITS ID, and then the findings the dampener STORED as merged into it (`need_view`, written
          // with the dampener's own grouping): only findings recorded on an EARLIER visit than this verdict's. The named ids go first,
          // so a finding's own word beats the one it was merged under. Nothing is matched by key here: not another case of the same
          // issue, not a need raised later, and not a need another reviewer raised elsewhere.
          ...addresses.map(
            (close): Statement => ({
              sql: closeSql('f.id = ?'),
              params: [close.outcome, round, verdict.reviewer, verdict.sha, task, close.finding],
            }),
          ),
          ...addresses.map(
            (close): Statement => ({
              sql: closeSql('f.id IN (SELECT finding_id FROM need_view WHERE task = f.task AND merged_into = ?)'),
              params: [close.outcome, round, verdict.reviewer, verdict.sha, task, close.finding],
            }),
          ),
        ],
        { entity: 'round', id: task },
      ),
    );
  }

  /** The word a reviewer gave on a commit in a round, if any. */
  async verdictOf(task: string, round: number, reviewer: string, sha: string): Promise<VerdictAt | undefined> {
    return unwrap(
      await this.db.read<VerdictAt>(
        'SELECT reviewer, sha, verdict, visit FROM verdicts WHERE task = ? AND round = ? AND reviewer = ? AND sha = ? LIMIT 1',
        [task, round, reviewer, sha],
      ),
    )[0];
  }

  /** Every verdict of a round, by reviewer then commit, each with the visit it was given on. */
  async verdicts(task: string, round: number): Promise<readonly VerdictAt[]> {
    return await drain<VerdictAt, VerdictAt>(
      async after =>
        unwrap(
          await this.db.page<VerdictAt>(
            `SELECT reviewer, sha, verdict, visit FROM verdicts
               WHERE task = ? AND round = ? AND (reviewer, sha) > (?, ?) ORDER BY reviewer, sha LIMIT ?`,
            [task, round, after?.reviewer ?? '', after?.sha ?? '', SMALL_PAGE],
          ),
        ),
      row => row,
    );
  }

  // ── the needs ledger ────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * The ids of every finding of the task that a verdict has addressed (closed for good): the only thing that closes a need. With `on`,
   * only the ones closed by a verdict of that round and visit (a need another seat closed on this very visit).
   */
  async closedNeeds(
    task: string,
    on?: { readonly round: number; readonly visit: number },
  ): Promise<ReadonlySet<string>> {
    const rows = await drain<{ readonly id: string }, string>(
      async after =>
        unwrap(
          await this.db.page<{ readonly id: string }>(
            `SELECT finding_id AS id FROM need_closures
               WHERE task = ? AND (? IS NULL OR (round = ? AND visit = ?)) AND finding_id > ? ORDER BY finding_id LIMIT ?`,
            [task, on?.round ?? null, on?.round ?? null, on?.visit ?? null, after ?? '', SMALL_PAGE],
          ),
        ),
      row => row.id,
    );
    return new Set(rows.map(row => row.id));
  }

  /**
   * The open-needs view the runner last wrote for the task: the open needs (each once), and what the dampener merged into each.
   * Empty before the runner has read the ledger.
   */
  async needView(task: string): Promise<{
    readonly open: ReadonlySet<string>;
    readonly mergedInto: ReadonlyMap<string, string>;
  }> {
    const rows = await drain<{ readonly id: string; readonly target: string | null }, string>(
      async after =>
        unwrap(
          await this.db.page<{ readonly id: string; readonly target: string | null }>(
            `SELECT finding_id AS id, merged_into AS target FROM need_view WHERE task = ? AND finding_id > ? ORDER BY finding_id LIMIT ?`,
            [task, after ?? '', SMALL_PAGE],
          ),
        ),
      row => row.id,
    );
    return {
      open: new Set(rows.filter(row => row.target === null).map(row => row.id)),
      mergedInto: new Map(rows.flatMap(row => (row.target === null ? [] : [[row.id, row.target] as const]))),
    };
  }

  /** Where a finding was recorded: its round and the visit of that round. `undefined` when it is not this task's. */
  async findingPlace(
    task: string,
    id: string,
  ): Promise<{ readonly round: number; readonly visit: number } | undefined> {
    return unwrap(
      await this.db.read<{ readonly round: number; readonly visit: number }>(
        'SELECT round, visit FROM findings WHERE id = ? AND task = ? LIMIT 1',
        [id, task],
      ),
    )[0];
  }

  // ── rulings ─────────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * Locks a ruling. It is built from the CANONICAL stored finding of this task (never from a copy the caller holds), by the rule
   * (`buildRuling`: the proof it weighed is the finding's own evidence, the evidence given and the open siblings' proof up to a byte budget). Stale when the finding is not
   * this task's. Answers the ruling as stored.
   */
  async addRuling(
    requestId: string,
    caller: string,
    task: string,
    request: RulingRequest,
  ): Promise<Result<Ruling, WriteRefusal>> {
    // The same word boundary as a request's (no unpaired surrogate, no oversized text), before any digest.
    const words = RulingWordsSchema.safeParse({
      ruledBy: request.ruledBy,
      reason: request.reason,
      given: request.given ?? [],
    });
    if (!words.success)
      throw new ApiError(
        400,
        `the ruling is not usable: ${words.error.issues[0]?.path.join('.') ?? ''} ${words.error.issues[0]?.message ?? ''}`.trim(),
        'invalid',
      );
    const finding = await this.finding(task, request.findingId);
    if (finding === undefined) return err('stale');
    const siblings = await this.siblingsOfIssue(task, finding.issue, finding.id);
    const ruling = buildRuling({ finding, siblings, ...request });
    const written = await this.store.write(
      { caller, requestId, payload: { op: 'ruling', task, ruling } },
      [
        {
          sql: `INSERT INTO rulings (task, issue, round, ruled_by, reason, finding_id, evidence_seen)
                  SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM findings WHERE id = ? AND task = ?)`,
          params: [
            task,
            finding.issue,
            ruling.round,
            ruling.ruledBy,
            ruling.reason,
            finding.id,
            JSON.stringify(ruling.evidenceSeen),
            finding.id,
            task,
          ],
          expectChanges: 1,
        },
      ],
      { entity: 'round', id: task },
    );
    return written.ok ? ok(ruling) : written;
  }

  /**
   * What a ruling weighs on the wire: its own text and the finding it carries. A RAW text column (reason, ruled_by, ids) is
   * measured as the worker will encode it, `json_quote`d: a control character is 1 stored byte and 6 on the page; `json` and
   * `evidence_seen` are already JSON text. A ruling whose finding is gone weighs its own
   * text alone (it is skipped on read).
   */
  private async rulingSizes(task: string, after: number, limit: number): Promise<readonly Sized[]> {
    return unwrap(
      await this.db.page<Sized>(
        `SELECT r.seq AS seq,
                  octet_length(json_quote(r.reason)) + octet_length(r.evidence_seen) + octet_length(json_quote(r.ruled_by))
                    + octet_length(json_quote(r.issue)) + octet_length(json_quote(r.finding_id))
                    + coalesce(octet_length(f.json) + octet_length(json_quote(f.reviewer)) + octet_length(json_quote(f.issue)), 0) AS bytes
             FROM rulings r LEFT JOIN findings f ON f.id = r.finding_id AND f.task = r.task
             WHERE r.task = ? AND r.seq > ? ORDER BY r.seq LIMIT ?`,
        [task, after, limit],
      ),
    );
  }

  private async rulingRows(task: string, after: number, upTo: number, limit: number): Promise<readonly RulingRow[]> {
    return unwrap(
      await this.db.page<RulingRow>(
        `SELECT ${RULING_COLUMNS} FROM rulings WHERE task = ? AND seq > ? AND seq <= ? ORDER BY seq LIMIT ?`,
        [task, after, upTo, limit],
      ),
    );
  }

  private async rulingsOf(task: string, rows: readonly RulingRow[]): Promise<readonly Ruling[]> {
    const findings = new Map<string, Finding | undefined>();
    const out: Ruling[] = [];
    for (const row of rows) {
      if (!findings.has(row.findingId)) findings.set(row.findingId, await this.finding(task, row.findingId));
      const finding = findings.get(row.findingId);
      if (finding === undefined) continue;
      out.push(
        RulingSchema.parse({
          finding,
          round: row.round,
          ruledBy: row.ruledBy,
          reason: row.reason,
          evidenceSeen: JSON.parse(row.evidenceSeen) as Evidence[],
        }),
      );
    }
    return out;
  }

  /** Every ruling of a task, oldest first, each with its finding as the findings table holds it. */
  async rulings(task: string): Promise<readonly Ruling[]> {
    return await this.rulingsOf(
      task,
      await this.drainByBytes<RulingRow>(
        async (after, limit) => await this.rulingSizes(task, after, limit),
        async (after, upTo, limit) => await this.rulingRows(task, after, upTo, limit),
      ),
    );
  }

  /** One page of a task's rulings after the cursor (a `seq`; `0` is the start), cut to the answer's byte budget. */
  async rulingsPage(task: string, after: number): Promise<Page<Ruling>> {
    const page = await this.pageByBytes<RulingRow>(
      after,
      async (from, limit) => await this.rulingSizes(task, from, limit),
      async (from, upTo, limit) => await this.rulingRows(task, from, upTo, limit),
    );
    return { rows: await this.rulingsOf(task, page.rows), next: page.next };
  }
}

const safeJson = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};

interface RoundMetaRow {
  readonly task: string;
  readonly n: number;
  readonly headSha: string | null;
  readonly state: RoundState;
  readonly startedAt: number;
  readonly endedAt: number | null;
  readonly missed: number;
  readonly rev: number;
  readonly generation: number;
  readonly specDigest: string | null;
  readonly visit: number;
}
interface RoundRecordRow extends RoundMetaRow {
  readonly checkpoint: string | null;
}

const META_COLUMNS = `task, n, head_sha AS headSha, state, started_at AS startedAt, ended_at AS endedAt, missed, rev,
  generation, spec_digest AS specDigest, visit`;
const META_SELECT = `SELECT ${META_COLUMNS} FROM rounds`;
const ROUND_SELECT = `SELECT ${META_COLUMNS}, checkpoint FROM rounds`;

const roundOf = (row: RoundRecordRow): RoundRecord => ({
  ...row,
  missed: row.missed === 1,
  checkpoint: row.checkpoint === null ? null : (JSON.parse(row.checkpoint) as unknown),
});

/**
 * The SET list of a round write: only the keys named, the checkpoint checked (a size the row keeps, well-formed Unicode) and as
 * the JSON text it stores. `patch` is what is stored AND digested: the value the checkpoint's text spells.
 */
export const roundSets = (
  task: string,
  n: number,
  given: RoundPatch,
): { readonly sets: readonly string[]; readonly params: readonly unknown[]; readonly patch: RoundPatch } => {
  let patch = given;
  const sets: string[] = [];
  const params: unknown[] = [];
  const put = (column: string, value: unknown): void => {
    sets.push(`${column} = ?`);
    params.push(value);
  };
  if (patch.headSha !== undefined) put('head_sha', patch.headSha);
  if (patch.state !== undefined) put('state', patch.state);
  if (patch.endedAt !== undefined) put('ended_at', patch.endedAt);
  if (patch.missed !== undefined) put('missed', patch.missed ? 1 : 0);
  if (patch.visit !== undefined) put('visit', patch.visit);
  if (patch.checkpoint !== undefined) {
    const encoded: string | undefined = JSON.stringify(patch.checkpoint);
    if (encoded === undefined) throw new ApiError(400, 'the checkpoint has no JSON form', 'invalid');
    const bytes = Buffer.byteLength(encoded, 'utf8');
    if (bytes > MAX_CHECKPOINT_BYTES)
      throw new ApiError(
        400,
        `the checkpoint of ${task} round ${String(n)} is ${String(bytes)} bytes: more than the ${String(MAX_CHECKPOINT_BYTES)} a round keeps (cut the log, keep the results)`,
        'invalid',
      );
    // What is stored AND digested is the JSON value the text spells (a Date is its string, an undefined member is gone), and a
    // lone surrogate in it has no UTF-8 and no canonical JSON: it is the caller's 400, never a digest failure.
    const kept: unknown = JSON.parse(encoded);
    if (holdsLoneSurrogate(kept))
      throw new ApiError(400, 'the checkpoint holds an unpaired surrogate: it must be well-formed Unicode', 'invalid');
    patch = { ...given, checkpoint: kept };
    put('checkpoint', encoded);
  }
  return { sets, params, patch };
};
