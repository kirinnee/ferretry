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
import { DB_LIMITS, requestDigest, type Statement, type WorkerDb } from '@ferretry/kernel/worker-db';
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
  type VerdictRow,
} from '../../contract/index.ts';
import { type RulingRequest, buildRuling } from './ruling.ts';
import { type LoopsStore, LoopsStoreError, type WriteRefusal, unwrap } from './store.ts';

export interface RoundRecord {
  readonly task: string;
  readonly n: number;
  readonly headSha: string | null;
  readonly state: RoundState;
  readonly startedAt: number;
  readonly endedAt: number | null;
  readonly missed: boolean;
  readonly checkpoint: unknown;
}

export interface RoleRecord {
  readonly task: string;
  readonly round: number;
  readonly ferret: string;
  readonly role: RoundRole;
  readonly lead: string;
  readonly startedAt: number;
}

/** What may change on a round row. Only the keys named are written. */
export interface RoundPatch {
  readonly headSha?: string;
  readonly state?: RoundState;
  readonly endedAt?: number;
  readonly missed?: boolean;
  readonly checkpoint?: unknown;
}

/** What a finding write answers for each finding: the engine's two ids, nothing of the words. */
export interface FindingReceipt {
  readonly id: string;
  readonly issue: string;
}

/** Where a request landed, as the request row keeps it (so an exact retry answers the ORIGINAL task and round). */
export interface Landed {
  readonly task: string;
  readonly round: number;
}

const LandedSchema = z.strictObject({ task: z.string().min(1), round: z.number().int().min(1) });

/**
 * A page of long text may carry at most this many bytes of rows as the worker encodes them. The cap is the worker's
 * (`DB_LIMITS.pageCapBytes`); the slack covers the array's own punctuation.
 */
const PAGE_BUDGET = DB_LIMITS.pageCapBytes - 16 * 1024;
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
export const findingsPayload = (task: string, findings: readonly FindingSubmission[]) => ({
  op: 'findings',
  task,
  findings,
});
/** What a verdict request IS, for its digest. */
export const verdictPayload = (task: string, verdict: VerdictRow) => ({
  op: 'verdict',
  task,
  sha: verdict.sha,
  verdict: verdict.verdict,
});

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

export class RoundStore {
  constructor(
    private readonly store: LoopsStore,
    private readonly db: WorkerDb,
  ) {}

  // ── paging rows of long text ────────────────────────────────────────────────────────────────────────────────────

  /**
   * Every row of a keyset (by `seq`), read in pages cut to the bytes the rows really hold. `sizes` names the rows after a seq with
   * the bytes of their text; `rows` reads the ones between two seqs. The rows are append-only, so what `sizes` named is what
   * `rows` finds.
   */
  private async drainByBytes<Row>(
    sizes: (after: number, limit: number) => Promise<readonly Sized[]>,
    rows: (after: number, upTo: number, limit: number) => Promise<readonly Row[]>,
  ): Promise<readonly Row[]> {
    const out: Row[] = [];
    let cursor = 0;
    for (;;) {
      const named = await sizes(cursor, SIZES_PAGE);
      let start = cursor;
      let last = cursor;
      let count = 0;
      let spent = 0;
      const flush = async (): Promise<void> => {
        if (count > 0) out.push(...(await rows(start, last, count)));
        start = last;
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
      if (named.length < SIZES_PAGE) return out;
      cursor = last;
    }
  }

  // ── rounds ──────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Starts round `n` of a task. Starting it again is a no-op: the first row stands. */
  async openRound(
    requestId: string,
    input: { readonly task: string; readonly n: number; readonly startedAt: number; readonly headSha?: string },
  ): Promise<void> {
    await this.store.writeSelf(
      requestId,
      input,
      [
        {
          sql: `INSERT INTO rounds (task, n, head_sha, state, started_at) VALUES (?, ?, ?, 'building', ?)
                  ON CONFLICT (task, n) DO NOTHING`,
          params: [input.task, input.n, input.headSha ?? null, input.startedAt],
        },
      ],
      { entity: 'round', id: input.task },
    );
  }

  /** Changes the named keys of a round. A round that is not there is left alone (the statement matches no row). */
  async updateRound(requestId: string, task: string, n: number, patch: RoundPatch): Promise<void> {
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
    if (patch.checkpoint !== undefined) put('checkpoint', JSON.stringify(patch.checkpoint));
    if (sets.length === 0) return;
    await this.store.writeSelf(
      requestId,
      { task, n, patch },
      [{ sql: `UPDATE rounds SET ${sets.join(', ')} WHERE task = ? AND n = ?`, params: [...params, task, n] }],
      { entity: 'round', id: task },
    );
  }

  async round(task: string, n: number): Promise<RoundRecord | undefined> {
    const rows = unwrap(
      await this.db.read<RoundRecordRow>(`${ROUND_SELECT} WHERE task = ? AND n = ? LIMIT 1`, [task, n]),
    );
    return rows[0] === undefined ? undefined : roundOf(rows[0]);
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

  // ── roles: who the engine started, and under which lead ─────────────────────────────────────────────────────────

  async addRole(requestId: string, role: RoleRecord): Promise<void> {
    await this.store.writeSelf(
      requestId,
      role,
      [
        {
          sql: `INSERT INTO round_roles (task, round, ferret, role, lead, started_at) VALUES (?, ?, ?, ?, ?, ?)
                  ON CONFLICT (task, round, ferret) DO NOTHING`,
          params: [role.task, role.round, role.ferret, role.role, role.lead, role.startedAt],
        },
      ],
      { entity: 'round', id: role.task },
    );
  }

  async roleOf(task: string, round: number, ferret: string): Promise<RoleRecord | undefined> {
    const rows = unwrap(
      await this.db.read<RoleRecord>(
        `SELECT task, round, ferret, role, lead, started_at AS startedAt FROM round_roles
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
            `SELECT task, round, ferret, role, lead, started_at AS startedAt FROM round_roles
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

  async findingCount(task: string, round: number): Promise<number> {
    const rows = unwrap(
      await this.db.read<{ n: number }>('SELECT count(*) AS n FROM findings WHERE task = ? AND round = ? LIMIT 1', [
        task,
        round,
      ]),
    );
    return rows[0]?.n ?? 0;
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
      readonly findings: readonly FindingSubmission[];
    },
  ): Promise<Result<true, WriteRefusal>> {
    const { task, round } = input;
    const reviewer = stamp.caller;
    const room = `(SELECT count(*) FROM findings WHERE task = ? AND round = ?) < ?`;
    const reviewing = `EXISTS (SELECT 1 FROM rounds WHERE task = ? AND n = ? AND state = 'reviewing'
                                 AND n = (SELECT max(n) FROM rounds WHERE task = ?))`;
    const statements: Statement[] = input.findings.flatMap((finding): Statement[] => {
      const { issue, ...words } = finding;
      const json = JSON.stringify(words);
      const common = [reviewer, finding.lens, stamp.requestId, json] as const;
      const guard = [task, round, MAX_FINDINGS_PER_ROUND, task, round, task] as const;
      if (issue !== undefined)
        return [
          {
            sql: `INSERT INTO findings (task, round, issue, reviewer, lens, request_id, json)
                    SELECT ?, ?, id, ?, ?, ?, ? FROM issues WHERE id = ? AND task = ? AND ${room} AND ${reviewing}`,
            params: [task, round, ...common, issue, task, ...guard],
            expectChanges: 1,
          },
        ];
      return [
        {
          sql: `INSERT INTO issues (task, first_round) SELECT ?, ? WHERE ${reviewing}`,
          params: [task, round, task, round, task],
          expectChanges: 1,
        },
        {
          sql: `INSERT INTO findings (task, round, issue, reviewer, lens, request_id, json)
                  SELECT ?, ?, id, ?, ?, ?, ? FROM issues WHERE seq = (SELECT max(seq) FROM issues)
                    AND ${room} AND ${reviewing}`,
          params: [task, round, ...common, ...guard],
          expectChanges: 1,
        },
      ];
    });
    const written = await this.store.write(
      {
        caller: reviewer,
        requestId: stamp.requestId,
        payload: findingsPayload(task, input.findings),
        result: JSON.stringify({ task, round }),
      },
      statements,
      { entity: 'round', id: task },
    );
    return written.ok ? ok(true) : written;
  }

  /** The ids a request's findings were given, in the order they were sent (a receipt: never the words). */
  async receiptOf(reviewer: string, requestId: string, landed: Landed): Promise<readonly FindingReceipt[]> {
    return unwrap(
      await this.db.page<FindingReceipt>(
        `SELECT id, issue FROM findings WHERE reviewer = ? AND request_id = ? AND task = ? AND round = ?
           ORDER BY seq LIMIT ?`,
        [reviewer, requestId, landed.task, landed.round, MAX_FINDINGS_PER_SUBMISSION],
      ),
    );
  }

  /** A round's findings in the order they were raised, to the last one. */
  async findings(task: string, round: number): Promise<readonly Finding[]> {
    const rows = await this.drainByBytes<FindingRow>(
      async (after, limit) =>
        unwrap(
          await this.db.page<Sized>(
            `SELECT seq, octet_length(json) + octet_length(reviewer) + octet_length(issue) AS bytes FROM findings
               WHERE task = ? AND round = ? AND seq > ? ORDER BY seq LIMIT ?`,
            [task, round, after, limit],
          ),
        ),
      async (after, upTo, limit) =>
        unwrap(
          await this.db.page<FindingRow>(
            `SELECT ${FINDING_COLUMNS} FROM findings WHERE task = ? AND round = ? AND seq > ? AND seq <= ?
               ORDER BY seq LIMIT ?`,
            [task, round, after, upTo, limit],
          ),
        ),
    );
    return rows.map(findingOf);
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

  // ── verdicts ────────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * A reviewer's verdict on one commit. Stale when the round is not `reviewing`, the commit is not its head now, or the reviewer
   * already gave one on that commit.
   */
  async recordVerdict(
    stamp: { readonly caller: string; readonly requestId: string },
    input: { readonly task: string; readonly round: number; readonly verdict: VerdictRow },
  ): Promise<Result<true, WriteRefusal>> {
    const { task, round, verdict } = input;
    const written = await this.store.write(
      {
        caller: stamp.caller,
        requestId: stamp.requestId,
        payload: verdictPayload(task, verdict),
        result: JSON.stringify({ task, round }),
      },
      [
        {
          sql: `INSERT INTO verdicts (task, round, reviewer, sha, verdict)
                  SELECT ?, ?, ?, ?, ? FROM rounds WHERE task = ? AND n = ? AND state = 'reviewing' AND head_sha = ?
                  ON CONFLICT (task, round, reviewer, sha) DO NOTHING`,
          params: [task, round, verdict.reviewer, verdict.sha, verdict.verdict, task, round, verdict.sha],
          expectChanges: 1,
        },
      ],
      { entity: 'round', id: task },
    );
    return written.ok ? ok(true) : written;
  }

  /** Every verdict of a round, by reviewer then commit. */
  async verdicts(task: string, round: number): Promise<readonly VerdictRow[]> {
    return await drain<VerdictRow, VerdictRow>(
      async after =>
        unwrap(
          await this.db.page<VerdictRow>(
            `SELECT reviewer, sha, verdict FROM verdicts
               WHERE task = ? AND round = ? AND (reviewer, sha) > (?, ?) ORDER BY reviewer, sha LIMIT ?`,
            [task, round, after?.reviewer ?? '', after?.sha ?? '', SMALL_PAGE],
          ),
        ),
      row => row,
    );
  }

  // ── rulings ─────────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * Locks a ruling. It is built from the CANONICAL stored finding of this task (never from a copy the caller holds), by the rule
   * (`buildRuling`: the proof it weighed is the finding's own evidence plus the evidence given). Stale when the finding is not
   * this task's. Answers the ruling as stored.
   */
  async addRuling(
    requestId: string,
    caller: string,
    task: string,
    request: RulingRequest,
  ): Promise<Result<Ruling, WriteRefusal>> {
    const finding = await this.finding(task, request.findingId);
    if (finding === undefined) return err('stale');
    const ruling = buildRuling({ finding, ...request });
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

  /** Every ruling of a task, oldest first, each with its finding as the findings table holds it. */
  async rulings(task: string): Promise<readonly Ruling[]> {
    const rows = await this.drainByBytes<RulingRow>(
      async (after, limit) =>
        unwrap(
          await this.db.page<Sized>(
            `SELECT seq, octet_length(reason) + octet_length(evidence_seen) + octet_length(ruled_by)
                          + octet_length(issue) + octet_length(finding_id) AS bytes
               FROM rulings WHERE task = ? AND seq > ? ORDER BY seq LIMIT ?`,
            [task, after, limit],
          ),
        ),
      async (after, upTo, limit) =>
        unwrap(
          await this.db.page<RulingRow>(
            `SELECT ${RULING_COLUMNS} FROM rulings WHERE task = ? AND seq > ? AND seq <= ? ORDER BY seq LIMIT ?`,
            [task, after, upTo, limit],
          ),
        ),
    );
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
}

const safeJson = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};

interface RoundRecordRow {
  readonly task: string;
  readonly n: number;
  readonly headSha: string | null;
  readonly state: RoundState;
  readonly startedAt: number;
  readonly endedAt: number | null;
  readonly missed: number;
  readonly checkpoint: string | null;
}

const ROUND_SELECT = `SELECT task, n, head_sha AS headSha, state, started_at AS startedAt, ended_at AS endedAt, missed, checkpoint FROM rounds`;

const roundOf = (row: RoundRecordRow): RoundRecord => ({
  ...row,
  missed: row.missed === 1,
  checkpoint: row.checkpoint === null ? null : (JSON.parse(row.checkpoint) as unknown),
});
