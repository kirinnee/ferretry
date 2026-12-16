/**
 * The round store (E9): typed reads and writes over the loops worker-db for rounds, findings, verdicts and rulings. Every list read
 * names its LIMIT and an index; a read that can hold long text (findings, rulings) is taken in small keyset pages, because the
 * worker refuses a page over 256 KiB. Every write is one `mutate` (a request stamp, guarded statements), so a retry with the same
 * request id answers the first answer and a write that a guard refuses changes nothing.
 *
 * The ENGINE's facts are minted here, in the insert itself: a finding's `id` and a new issue's id are allocated by the database
 * (`fnd-12`, `iss-3`), never by a reviewer and never by a read-then-write.
 */
import type { Statement, WorkerDb } from '@ferretry/kernel/worker-db';
import {
  type Evidence,
  type Finding,
  FindingSchema,
  type FindingSubmission,
  MAX_FINDINGS_PER_ROUND,
  type RoundRole,
  type RoundState,
  type Ruling,
  RulingSchema,
  type VerdictRow,
} from '../../contract/index.ts';
import { type RulingInput, buildRuling } from './ruling.ts';
import { type LoopsStore, type WriteRefusal, unwrap } from './store.ts';
import type { Result } from '@ferretry/std';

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

/** Rows of long text are read this many at a time (a page of findings must fit the worker's 256 KiB cap). */
const TEXT_PAGE = 16;
const MAX_ISSUES = 500;
const MAX_ROLES = 64;
const MAX_VERDICTS = 500;
const MAX_ROUNDS = 1000;
const MAX_RULINGS = 500;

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
  readonly finding: string;
  readonly evidenceSeen: string;
}

const findingOf = (row: FindingRow): Finding =>
  FindingSchema.parse({ ...(JSON.parse(row.json) as object), id: row.id, issue: row.issue, reviewer: row.reviewer });

const FINDING_COLUMNS = 'seq, id, issue, reviewer, json';

export class RoundStore {
  constructor(
    private readonly store: LoopsStore,
    private readonly db: WorkerDb,
  ) {}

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
    const rows = unwrap(
      await this.db.page<{ n: number }>('SELECT n FROM rounds WHERE task = ? ORDER BY n LIMIT ?', [task, MAX_ROUNDS]),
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

  async roles(task: string, round: number): Promise<readonly RoleRecord[]> {
    return unwrap(
      await this.db.page<RoleRecord>(
        `SELECT task, round, ferret, role, lead, started_at AS startedAt FROM round_roles
           WHERE task = ? AND round = ? ORDER BY started_at, ferret LIMIT ?`,
        [task, round, MAX_ROLES],
      ),
    );
  }

  // ── issues and findings ─────────────────────────────────────────────────────────────────────────────────────────

  async issues(task: string): Promise<readonly { readonly id: string; readonly firstRound: number }[]> {
    return unwrap(
      await this.db.page<{ id: string; firstRound: number }>(
        'SELECT id, first_round AS firstRound FROM issues WHERE task = ? ORDER BY seq LIMIT ?',
        [task, MAX_ISSUES],
      ),
    );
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
   * One transaction: each finding gets an id the database allocates, and an issue the reviewer named (which must be this task's)
   * or a NEW one minted in the same transaction. Stale when the round is full or a named issue is not the task's.
   */
  async submitFindings(
    stamp: { readonly caller: string; readonly requestId: string },
    input: {
      readonly task: string;
      readonly round: number;
      readonly reviewer: string;
      readonly findings: readonly FindingSubmission[];
    },
  ): Promise<Result<readonly Finding[], WriteRefusal>> {
    const { task, round, reviewer } = input;
    const room = `(SELECT count(*) FROM findings WHERE task = ? AND round = ?) < ?`;
    const statements: Statement[] = input.findings.flatMap((finding): Statement[] => {
      const { issue, ...words } = finding;
      const json = JSON.stringify(words);
      const common = [reviewer, finding.lens, stamp.requestId, json] as const;
      if (issue !== undefined)
        return [
          {
            sql: `INSERT INTO findings (task, round, issue, reviewer, lens, request_id, json)
                    SELECT ?, ?, id, ?, ?, ?, ? FROM issues WHERE id = ? AND task = ? AND ${room}`,
            params: [task, round, ...common, issue, task, task, round, MAX_FINDINGS_PER_ROUND],
            expectChanges: 1,
          },
        ];
      return [
        { sql: 'INSERT INTO issues (task, first_round) VALUES (?, ?)', params: [task, round], expectChanges: 1 },
        {
          sql: `INSERT INTO findings (task, round, issue, reviewer, lens, request_id, json)
                  SELECT ?, ?, id, ?, ?, ?, ? FROM issues WHERE seq = (SELECT max(seq) FROM issues) AND ${room}`,
          params: [task, round, ...common, task, round, MAX_FINDINGS_PER_ROUND],
          expectChanges: 1,
        },
      ];
    });
    const written = await this.store.write(
      { caller: stamp.caller, requestId: stamp.requestId, payload: { task, round, findings: input.findings } },
      statements,
      { entity: 'round', id: task },
    );
    if (!written.ok) return written;
    return { ok: true, value: (await this.findingsByRequest(reviewer, stamp.requestId)).findings };
  }

  /** The findings a reviewer's request made, in the order they were sent, and the round they were sent in. */
  async findingsByRequest(
    reviewer: string,
    requestId: string,
  ): Promise<{ readonly round: number; readonly findings: readonly Finding[] }> {
    const rows = unwrap(
      await this.db.page<FindingRow & { readonly round: number }>(
        `SELECT ${FINDING_COLUMNS}, round FROM findings WHERE reviewer = ? AND request_id = ? ORDER BY seq LIMIT ?`,
        [reviewer, requestId, 25],
      ),
    );
    return { round: rows[0]?.round ?? 0, findings: rows.map(findingOf) };
  }

  /** A round's findings in the order they were raised (at most `MAX_FINDINGS_PER_ROUND`, a few at a time). */
  async findings(task: string, round: number): Promise<readonly Finding[]> {
    const out: Finding[] = [];
    let after = 0;
    while (out.length < MAX_FINDINGS_PER_ROUND) {
      const rows = unwrap(
        await this.db.page<FindingRow>(
          `SELECT ${FINDING_COLUMNS} FROM findings WHERE task = ? AND round = ? AND seq > ? ORDER BY seq LIMIT ?`,
          [task, round, after, TEXT_PAGE],
        ),
      );
      out.push(...rows.map(findingOf));
      const last = rows.at(-1);
      if (last === undefined || rows.length < TEXT_PAGE) break;
      after = last.seq;
    }
    return out;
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
      { caller: stamp.caller, requestId: stamp.requestId, payload: input },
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
    return written.ok ? { ok: true, value: true } : written;
  }

  async verdicts(task: string, round: number): Promise<readonly VerdictRow[]> {
    return unwrap(
      await this.db.page<VerdictRow>(
        'SELECT reviewer, sha, verdict FROM verdicts WHERE task = ? AND round = ? ORDER BY reviewer, sha LIMIT ?',
        [task, round, MAX_VERDICTS],
      ),
    );
  }

  // ── rulings ─────────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * Locks a ruling, built by the rule (`buildRuling`: the proof it weighed includes the ruled finding's own). Stale when the ruled
   * finding is not this task's. Answers the ruling as stored.
   */
  async addRuling(
    requestId: string,
    caller: string,
    task: string,
    input: RulingInput,
  ): Promise<Result<Ruling, WriteRefusal>> {
    const ruling = buildRuling(input);
    const written = await this.store.write(
      { caller, requestId, payload: { task, ruling } },
      [
        {
          sql: `INSERT INTO rulings (task, issue, round, ruled_by, reason, finding, evidence_seen)
                  SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM findings WHERE id = ? AND task = ?)`,
          params: [
            task,
            ruling.finding.issue,
            ruling.round,
            ruling.ruledBy,
            ruling.reason,
            JSON.stringify(ruling.finding),
            JSON.stringify(ruling.evidenceSeen),
            ruling.finding.id,
            task,
          ],
          expectChanges: 1,
        },
      ],
      { entity: 'round', id: task },
    );
    return written.ok ? { ok: true, value: ruling } : written;
  }

  /** Every ruling of a task, oldest first. */
  async rulings(task: string): Promise<readonly Ruling[]> {
    const out: Ruling[] = [];
    let after = 0;
    while (out.length < MAX_RULINGS) {
      const rows = unwrap(
        await this.db.page<RulingRow>(
          `SELECT seq, issue, round, ruled_by AS ruledBy, reason, finding, evidence_seen AS evidenceSeen
             FROM rulings WHERE task = ? AND seq > ? ORDER BY seq LIMIT ?`,
          [task, after, TEXT_PAGE],
        ),
      );
      out.push(
        ...rows.map(row =>
          RulingSchema.parse({
            finding: JSON.parse(row.finding),
            round: row.round,
            ruledBy: row.ruledBy,
            reason: row.reason,
            evidenceSeen: JSON.parse(row.evidenceSeen) as Evidence[],
          }),
        ),
      );
      const last = rows.at(-1);
      if (last === undefined || rows.length < TEXT_PAGE) break;
      after = last.seq;
    }
    return out;
  }
}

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
