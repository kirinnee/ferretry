/** Durable facts for money: generations, members, final reads, unknown duration, and stop decisions. */
import type { WorkerDb } from '@ferretry/kernel/worker-db';
import type { RoundRunRow } from '../../../contract/round-run.ts';
import { type LoopsStore, unwrap } from '../store.ts';
import type { MoneyUnknownBecause } from '../../../contract/money.ts';
import type { MoneyRun, MoneyScope } from './money.ts';
import type { MoneyMember } from './money-source.ts';
import { runMoneyLimits, type MoneyRunLimits, type LimitLevel } from '../../../contract/effective.ts';

export interface MoneyRunRow extends MoneyRun {
  readonly endedAt: number | null;
  readonly specDigest: string | null;
  readonly specVersion: number | null;
  readonly unknownMs: number;
  readonly stopKey: string | null;
  readonly allowedLimits: string | null;
}
export interface MoneyMemberRow extends MoneyMember {
  readonly intent: string | null;
  readonly detached: number;
  readonly closedFlag: number;
  readonly closeWaitMs: number;
  readonly pending: number;
  readonly finalPartialFlag: number;
}
export interface MoneyStop {
  readonly key: string;
  readonly scope: MoneyScope | 'unknown';
  readonly subject: string;
  readonly dayStart: number;
  readonly sentence: string;
  readonly at: number;
  readonly runs: readonly {
    readonly task: string;
    readonly generation: number;
    readonly folder: string;
    readonly title?: string;
  }[];
  readonly resetsAtMs: number;
  readonly timeZone: string;
  readonly setBy?: LimitLevel;
  readonly usedUsd?: number;
  readonly limitUsd?: number;
  /** Of an 'unknown' stop: why, by its name, so that the item adds only a way on that helps (never read from the sentence). */
  readonly because?: MoneyUnknownBecause;
  /** With `because`: the ids of the ferrets it speaks of. */
  readonly ferrets?: readonly string[];
  /** The saved details could not be read: `runs` then come from the runs that still carry this key, and no time or amount is known. */
  readonly damaged?: true;
  /** With `damaged`: the runs table could not be read either, so nobody can say that every run is settled. */
  readonly carriersUnread?: true;
}

type StopDetails = Pick<
  MoneyStop,
  'runs' | 'resetsAtMs' | 'timeZone' | 'setBy' | 'usedUsd' | 'limitUsd' | 'because' | 'ferrets'
>;

/**
 * One stop row with its saved details. A row whose details cannot be read becomes a stop that says so, ALONE: the others stay readable, so
 * one damaged row never leaves every stop (and every item) unread.
 */
function stopOf(row: Omit<MoneyStop, keyof StopDetails> & { readonly details: string }): MoneyStop | undefined {
  const { details, ...rest } = row;
  try {
    const parsed: unknown = JSON.parse(details);
    if (typeof parsed !== 'object' || parsed === null || !Array.isArray((parsed as StopDetails).runs))
      throw new Error('details is not a stop');
    return { ...rest, ...(parsed as StopDetails) };
  } catch {
    return undefined;
  }
}

const RUN_COLUMNS = `task, generation, project, started_at AS startedAt, ended_at AS endedAt,
  spec_digest AS specDigest, spec_version AS specVersion, unknown_ms AS unknownMs, stop_key AS stopKey, allowed_limits AS allowedLimits`;
const MEMBER_COLUMNS = `ferret AS id, task, generation, project, started_at AS startedAt, ended_at AS endedAt,
  start_usd_micros AS startUsdMicros, final_usd_micros AS finalUsdMicros, final_partial AS finalPartialFlag,
  closed AS closedFlag, close_wait_ms AS closeWaitMs, intent, detached, pending`;
const STOP_COLUMNS = `key, scope, subject, day_start AS dayStart, sentence, at, details`;
const PAGE = 500;

export class MoneyStore {
  #backfilled: Promise<void> | undefined;
  constructor(
    private readonly store: LoopsStore,
    private readonly db: WorkerDb,
    /** How many rows one read takes; a test makes it small to walk every page. */
    private readonly page: number = PAGE,
  ) {}

  private async write(sql: string, params: readonly unknown[]): Promise<void> {
    await this.store.writeSelf(`money:${crypto.randomUUID()}`, {}, [{ sql, params }], { entity: 'round', id: 'money' });
  }

  /** Add facts from the previous build; never rewrite its rows. A machine with no runs writes nothing. */
  async backfill(): Promise<void> {
    this.#backfilled ??= this.backfillOnce().catch(error => {
      this.#backfilled = undefined;
      throw error;
    });
    await this.#backfilled;
  }

  private async backfillOnce(): Promise<void> {
    const any = unwrap(await this.db.read<{ task: string }>('SELECT task FROM round_runs LIMIT 1'))[0];
    if (any === undefined) return;
    await this.write(
      `INSERT INTO round_money_runs (task, generation, project, started_at, ended_at, spec_digest)
      SELECT p.task, p.generation, p.project, p.started_at, p.ended_at,
        (SELECT spec_digest FROM rounds WHERE task = p.task AND generation = p.generation ORDER BY n LIMIT 1)
      FROM round_runs p WHERE 1 ON CONFLICT (task, generation) DO NOTHING`,
      [],
    );
    await this.write(
      `INSERT INTO round_money_runs (task, generation, project, started_at, ended_at, spec_digest)
      SELECT d.task, d.generation, p.project, min(d.started_at), max(d.ended_at), min(d.spec_digest)
      FROM rounds d JOIN round_runs p ON p.task = d.task GROUP BY d.task, d.generation
      ON CONFLICT (task, generation) DO NOTHING`,
      [],
    );
    await this.write(
      `INSERT INTO round_money_members (ferret, task, generation, project, started_at, ended_at)
      SELECT r.ferret, r.task, r.generation, p.project, min(r.started_at), max(r.ended_at)
      FROM round_roles r JOIN round_runs p ON p.task = r.task GROUP BY r.ferret, r.task, r.generation
      ON CONFLICT (ferret, task, generation) DO NOTHING`,
      [],
    );
  }

  async intentExists(intent: string, unlaunched = false): Promise<boolean> {
    return (
      unwrap(
        await this.db.read<{ one: number }>(
          `SELECT 1 AS one FROM round_starts s
      JOIN rounds r ON r.task = s.task AND r.n = s.round AND r.generation = s.generation
      JOIN round_runs p ON p.task = s.task AND p.generation = s.generation
      WHERE s.request_id = ? AND r.state != 'closed' AND p.state = 'active' AND (? = 0 OR s.ferret IS NULL) LIMIT 1`,
          [intent, unlaunched ? 1 : 0],
        ),
      ).length > 0
    );
  }

  async run(task: string, generation: number): Promise<MoneyRunRow | undefined> {
    return unwrap(
      await this.db.read<MoneyRunRow>(
        `SELECT ${RUN_COLUMNS} FROM round_money_runs WHERE task = ? AND generation = ? LIMIT 1`,
        [task, generation],
      ),
    )[0];
  }

  async hasRunFor(task: string, version: number): Promise<'yes' | 'no' | 'unknown'> {
    const rows = unwrap(
      await this.db.read<{ found: number; older: number }>(
        'SELECT coalesce(max(spec_version = ?), 0) AS found, coalesce(max(spec_version IS NULL), 0) AS older FROM round_money_runs WHERE task = ?',
        [version, task],
      ),
    );
    return rows[0]?.found === 1 ? 'yes' : rows[0]?.older === 1 ? 'unknown' : 'no';
  }

  /** All generations that started today OR still have members whose whole cost overlaps today. Keyset, no silent cap. */
  async runs(dayStart: number): Promise<readonly MoneyRunRow[]> {
    const result: MoneyRunRow[] = [];
    let task = '';
    let generation = 0;
    for (;;) {
      const rows = unwrap(
        await this.db.page<MoneyRunRow>(
          `SELECT ${RUN_COLUMNS} FROM round_money_runs r
        WHERE (task > ? OR (task = ? AND generation > ?)) AND
          (started_at >= ? OR ended_at IS NULL OR ended_at >= ? OR EXISTS
            (SELECT 1 FROM round_money_members m WHERE m.task = r.task AND m.generation = r.generation AND (m.ended_at IS NULL OR m.ended_at >= ?)))
        ORDER BY task, generation LIMIT ?`,
          [task, task, generation, dayStart, dayStart, dayStart, this.page],
        ),
      );
      result.push(...rows);
      const last = rows.at(-1);
      if (last === undefined || rows.length < this.page) return result;
      task = last.task;
      generation = last.generation;
    }
  }

  async rememberRun(run: MoneyRun, digest?: string, version?: number, limits?: MoneyRunLimits): Promise<void> {
    await this.write(
      `INSERT INTO round_money_runs (task, generation, project, started_at, spec_digest, spec_version, allowed_limits)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (task, generation) DO UPDATE
      SET spec_digest = coalesce(round_money_runs.spec_digest, excluded.spec_digest),
      allowed_limits = coalesce(round_money_runs.allowed_limits, excluded.allowed_limits)`,
      [
        run.task,
        run.generation,
        run.project,
        run.startedAt,
        digest ?? null,
        version ?? null,
        limits === undefined ? null : JSON.stringify(runMoneyLimits(limits)),
      ],
    );
  }

  /** A good read of the same approved spec replaces the two stored amounts, so the stored pair is never older than the settings. */
  async setAllowedLimits(run: Pick<MoneyRun, 'task' | 'generation'>, limits: MoneyRunLimits): Promise<void> {
    await this.write(
      'UPDATE round_money_runs SET allowed_limits = ? WHERE task = ? AND generation = ? AND stop_key IS NULL',
      [JSON.stringify(runMoneyLimits(limits)), run.task, run.generation],
    );
  }

  async member(id: string, run?: Pick<MoneyRun, 'task' | 'generation'>): Promise<MoneyMemberRow | undefined> {
    const row = unwrap(
      await this.db.read<Omit<MoneyMemberRow, 'live'> & { finalUsdMicros: number | null }>(
        `SELECT ${MEMBER_COLUMNS} FROM round_money_members WHERE ferret = ? AND (? IS NULL OR (task = ? AND generation = ?)) ORDER BY started_at DESC LIMIT 1`,
        [id, run?.task ?? null, run?.task ?? null, run?.generation ?? null],
      ),
    )[0];
    return row === undefined ? undefined : this.memberOf(row);
  }

  /** The last good look (at most one write a minute), or `undefined` when none was ever written. */
  async lastGoodLook(): Promise<number | undefined> {
    return unwrap(await this.db.read<{ at: number }>('SELECT at FROM round_money_look WHERE id = 1'))[0]?.at;
  }

  async rememberGoodLook(at: number): Promise<void> {
    await this.write(
      'INSERT INTO round_money_look (id, at) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET at = excluded.at',
      [at],
    );
  }

  async hasUnclosedMembers(): Promise<boolean> {
    return unwrap(await this.db.read('SELECT ferret FROM round_money_members WHERE closed = 0 LIMIT 1')).length > 0;
  }

  async heldRuns(): Promise<readonly MoneyRunRow[]> {
    const result: MoneyRunRow[] = [];
    let task = '';
    let generation = 0;
    for (;;) {
      const rows = unwrap(
        await this.db.page<MoneyRunRow>(
          `SELECT ${RUN_COLUMNS} FROM round_money_runs
        WHERE stop_key IS NOT NULL AND (task, generation) > (?, ?) ORDER BY task, generation LIMIT ?`,
          [task, generation, this.page],
        ),
      );
      result.push(...rows);
      const last = rows.at(-1);
      if (last === undefined || rows.length < this.page) return result;
      task = last.task;
      generation = last.generation;
    }
  }

  /** undefined is a full history read; null is bounded while Usage's day is unknown. */
  async members(
    dayStart?: number | null,
    runs: readonly Pick<MoneyRun, 'task' | 'generation'>[] = [],
  ): Promise<readonly MoneyMemberRow[]> {
    const result: MoneyMemberRow[] = [];
    let after = '';
    let task = '';
    let generation = 0;
    const identities = [...new Map(runs.map(run => [`${run.task}:${run.generation}`, run])).values()];
    const runFilter = identities.map(() => '(task = ? AND generation = ?)').join(' OR ');
    const filter =
      dayStart === undefined
        ? ''
        : `AND (closed = 0 OR ended_at IS NULL OR
      (? IS NOT NULL AND ended_at >= ?) ${runFilter === '' ? '' : `OR ${runFilter}`})`;
    const args =
      dayStart === undefined ? [] : [dayStart, dayStart, ...identities.flatMap(run => [run.task, run.generation])];
    for (;;) {
      const rows = unwrap(
        await this.db.page<Omit<MoneyMemberRow, 'live'> & { finalUsdMicros: number | null }>(
          `SELECT ${MEMBER_COLUMNS} FROM round_money_members WHERE (ferret, task, generation) > (?, ?, ?)
          ${filter} ORDER BY ferret, task, generation LIMIT ?`,
          [after, task, generation, ...args, this.page],
        ),
      );
      result.push(...rows.map(row => this.memberOf(row)));
      const last = rows.at(-1);
      if (last === undefined || rows.length < this.page) return result;
      after = last.id;
      task = last.task;
      generation = last.generation;
    }
  }

  private memberOf(
    row: Omit<MoneyMemberRow, 'live' | 'finalUsdMicros'> & { finalUsdMicros: number | null },
  ): MoneyMemberRow {
    const { finalUsdMicros, ...rest } = row;
    return {
      ...rest,
      live: row.endedAt === null && row.detached === 0 && row.closedFlag === 0,
      closed: row.closedFlag === 1,
      finalPartial: row.finalPartialFlag === 1,
      ...(finalUsdMicros === null ? {} : { finalUsdMicros }),
    };
  }

  async admit(member: MoneyMember, intent?: string): Promise<void> {
    await this.write(
      `INSERT INTO round_money_members (ferret, task, generation, project, started_at, intent, pending, start_usd_micros)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?) ON CONFLICT (ferret, task, generation) DO UPDATE SET ended_at = NULL, final_usd_micros = NULL, final_partial = 0, close_wait_ms = 0
        WHERE round_money_members.task = excluded.task AND round_money_members.generation = excluded.generation AND detached = 0 AND closed = 0`,
      [
        member.id,
        member.task,
        member.generation,
        member.project,
        member.startedAt,
        intent ?? null,
        member.startUsdMicros ?? 0,
      ],
    );
  }

  async ended(member: Pick<MoneyMember, 'id' | 'task' | 'generation'>, at: number): Promise<void> {
    await this.write(
      'UPDATE round_money_members SET ended_at = ? WHERE ferret = ? AND task = ? AND generation = ? AND ended_at IS NULL',
      [at, member.id, member.task, member.generation],
    );
  }

  /** Only a Usage read made after the stop is final. A resume clears this through admit. */
  async final(member: MoneyMember, usdMicros: number): Promise<void> {
    await this.write(
      'UPDATE round_money_members SET final_usd_micros = ?, final_partial = 0 WHERE ferret = ? AND task = ? AND generation = ? AND ended_at IS NOT NULL AND closed = 0 AND (final_usd_micros IS NULL OR final_partial = 1)',
      [usdMicros, member.id, member.task, member.generation],
    );
  }

  /** A closing membership's known floor survives a restart; a later whole read replaces it. Never a running sum. */
  async endingFloor(member: MoneyMember, usdMicros: number): Promise<void> {
    await this.write(
      'UPDATE round_money_members SET final_usd_micros = max(coalesce(final_usd_micros, 0), ?), final_partial = 1 WHERE ferret = ? AND task = ? AND generation = ? AND ended_at IS NOT NULL AND closed = 0 AND (final_usd_micros IS NULL OR final_partial = 1)',
      [usdMicros, member.id, member.task, member.generation],
    );
  }

  async release(id: string, run: Pick<MoneyRun, 'task' | 'generation'>): Promise<void> {
    // A reservation that never became a session carries no spend. Never delete an ended/read member.
    await this.write(
      'DELETE FROM round_money_members WHERE ferret = ? AND task = ? AND generation = ? AND pending = 1 AND ended_at IS NULL AND final_usd_micros IS NULL',
      [id, run.task, run.generation],
    );
  }

  async undoAdmission(id: string, run: Pick<MoneyRun, 'task' | 'generation'>, before?: MoneyMemberRow): Promise<void> {
    if (before === undefined) return await this.release(id, run);
    await this.write(
      `UPDATE round_money_members SET ended_at = ?, final_usd_micros = ?, final_partial = ?, close_wait_ms = ?
      WHERE ferret = ? AND task = ? AND generation = ?`,
      [
        before.endedAt,
        before.finalUsdMicros ?? null,
        before.finalPartialFlag,
        before.closeWaitMs,
        id,
        run.task,
        run.generation,
      ],
    );
  }

  async observed(member: MoneyMember): Promise<void> {
    await this.write(
      'UPDATE round_money_members SET pending = 0 WHERE ferret = ? AND task = ? AND generation = ? AND pending = 1',
      [member.id, member.task, member.generation],
    );
  }

  async closeMembership(
    member: MoneyMember,
    rawUsdMicros: number | undefined,
    partial: boolean,
    detached = false,
  ): Promise<void> {
    await this.write(
      `UPDATE round_money_members SET closed = 1, detached = max(detached, ?), final_usd_micros = ?, final_partial = ?
      WHERE ferret = ? AND task = ? AND generation = ?`,
      [detached ? 1 : 0, rawUsdMicros ?? null, partial ? 1 : 0, member.id, member.task, member.generation],
    );
  }

  async closingWait(member: MoneyMember, elapsedMs: number): Promise<void> {
    await this.write(
      'UPDATE round_money_members SET close_wait_ms = ? WHERE ferret = ? AND task = ? AND generation = ?',
      [elapsedMs, member.id, member.task, member.generation],
    );
  }

  async unknown(run: MoneyRun, elapsedMs: number): Promise<void> {
    await this.write('UPDATE round_money_runs SET unknown_ms = ? WHERE task = ? AND generation = ?', [
      elapsedMs,
      run.task,
      run.generation,
    ]);
  }

  async stop(stop: MoneyStop, affected: readonly MoneyRun[]): Promise<void> {
    await this.store.writeSelf(
      `money-stop:${stop.key}`,
      { key: stop.key },
      [
        {
          // Written only while at least one of its runs still carries no stop: a second decision about the same run (the lane may be
          // open beside a slow one) makes no second row and no second item.
          sql: `INSERT INTO round_money_stops (key, scope, subject, day_start, sentence, at, details)
          SELECT ?, ?, ?, ?, ?, ?, ?
          WHERE EXISTS (SELECT 1 FROM round_money_runs WHERE stop_key IS NULL AND (${affected.map(() => '(task = ? AND generation = ?)').join(' OR ')}))
          ON CONFLICT (key) DO NOTHING`,
          params: [
            stop.key,
            stop.scope,
            stop.subject,
            stop.dayStart,
            stop.sentence,
            stop.at,
            JSON.stringify({
              runs: stop.runs,
              resetsAtMs: stop.resetsAtMs,
              timeZone: stop.timeZone,
              setBy: stop.setBy,
              usedUsd: stop.usedUsd,
              limitUsd: stop.limitUsd,
              because: stop.because,
              ferrets: stop.ferrets,
            }),
            ...affected.flatMap(run => [run.task, run.generation]),
          ],
        },
        ...affected.map(run => ({
          sql: 'UPDATE round_money_runs SET stop_key = ? WHERE task = ? AND generation = ? AND stop_key IS NULL',
          params: [stop.key, run.task, run.generation],
        })),
      ],
      { entity: 'round', id: affected[0]?.task ?? 'money' },
    );
  }

  /**
   * A stop row's details that cannot be read: the stop stays, marked `damaged`, and its runs are taken from the runs table, which still
   * knows which runs carry its key. Nobody is told "all settled" for it while one does, and no time or amount is made up.
   */
  private async stopRead(row: Omit<MoneyStop, keyof StopDetails> & { readonly details: string }): Promise<MoneyStop> {
    const read = stopOf(row);
    if (read !== undefined) return read;
    const { details: _details, ...rest } = row;
    let runs: MoneyStop['runs'] = [];
    let unread = false;
    try {
      const carrying = unwrap(
        await this.db.read<{ readonly task: string; readonly generation: number }>(
          'SELECT task, generation FROM round_money_runs WHERE stop_key = ?',
          [row.key],
        ),
      );
      runs = carrying.map(each => ({ task: each.task, generation: each.generation, folder: '' }));
    } catch {
      unread = true; // No run can be named: the stop still reads as damaged, and "settled" is never said for it (see `pending`).
    }
    return {
      ...rest,
      sentence: 'This stop could not be read.',
      runs,
      resetsAtMs: 0,
      timeZone: '',
      damaged: true,
      ...(unread ? { carriersUnread: true as const } : {}),
    };
  }

  async stops(): Promise<readonly MoneyStop[]> {
    const out: MoneyStop[] = [];
    let after = '';
    for (;;) {
      const rows = unwrap(
        await this.db.page<Omit<MoneyStop, keyof StopDetails> & { readonly details: string }>(
          `SELECT ${STOP_COLUMNS} FROM round_money_stops WHERE cleared_at IS NULL AND key > ? ORDER BY key LIMIT ?`,
          [after, this.page],
        ),
      );
      for (const row of rows) out.push((await this.stopRead(row)) as MoneyStop);
      const last = rows.at(-1);
      if (last === undefined || rows.length < this.page) return out;
      after = last.key;
    }
  }

  /** One item's saved decision, including after allowance, so an interrupted second step remains recoverable. */
  async stopSnapshot(key: string): Promise<MoneyStop | undefined> {
    const row = unwrap(
      await this.db.read<Omit<MoneyStop, keyof StopDetails> & { details: string }>(
        `SELECT ${STOP_COLUMNS} FROM round_money_stops WHERE key = ?`,
        [key],
      ),
    )[0];
    return row === undefined ? undefined : await this.stopRead(row);
  }

  async clearStop(run: MoneyRun, at: number): Promise<void> {
    const held = await this.run(run.task, run.generation);
    if (held?.stopKey === null || held?.stopKey === undefined) return;
    await this.store.writeSelf(
      `money-allow:${crypto.randomUUID()}`,
      {},
      [
        {
          sql: 'UPDATE round_money_runs SET stop_key = NULL WHERE task = ? AND generation = ?',
          params: [run.task, run.generation],
        },
        {
          sql: `UPDATE round_money_stops SET cleared_at = ? WHERE key = ?
          AND NOT EXISTS (SELECT 1 FROM round_money_runs WHERE stop_key = ?)`,
          params: [at, held.stopKey, held.stopKey],
        },
      ],
      { entity: 'round', id: run.task },
    );
  }

  async finish(run: RoundRunRow): Promise<void> {
    if (run.endedAt === null) return;
    await this.write(
      'UPDATE round_money_runs SET ended_at = ?, unknown_ms = 0 WHERE task = ? AND generation = ? AND ended_at IS NULL',
      [run.endedAt, run.task, run.generation],
    );
  }
}
