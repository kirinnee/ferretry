import { FerretIdSchema, type FerretsApi } from '@ferretry/core-ferrets/contract';
import { type BoardSkip, CardRefSchema, type TaskRef } from '../../../contract/index.ts';
import { BoardUnavailableError, type FerretFocus } from '../../lib/board/index.ts';
import type { SerialRun } from '../../lib/projects/serial.ts';
import { SELF_CALLER, requestDigest } from '@ferretry/kernel/worker-db';
import { FOCUS_COLUMNS } from './board-db-sql.ts';
import type { BoardDb } from './lazy-db.ts';
import { refusalOf } from './sqlite-task-store.ts';

const SECTION = 'board:focus';
/** Rows one page of {@link SqliteFerretFocus.focusOfAll} reads (halved when a page is too large). */
const PAGE = 500;

interface FocusRow {
  readonly ferret: string;
  readonly task: string | null;
  readonly anchor: string | null;
  readonly skip_reason: string | null;
  readonly skip_at: string | null;
}

const refOf = (text: string | null): TaskRef | null => {
  if (text === null) return null;
  try {
    const parsed = CardRefSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};

/**
 * Which task each ferret works on, the task its own delegations go under, and why its work has no task: ONE ROW per
 * ferret in `board.sqlite` (`focus_rows`, PLAN §13c). The ferret's archive deletes its row in the same transaction that
 * archives its steps, so the table holds live ferrets only. A ferret that does not exist cannot be focused:
 * `setFocus` and `skip` answer `false`.
 *
 * A database that cannot be read or written is never read as "no focus" and a write that did not land is never
 * reported done: each is warned about and refused as an unavailable board.
 */
export class SqliteFerretFocus implements FerretFocus {
  constructor(
    private readonly db: BoardDb,
    private readonly ferrets: Pick<FerretsApi, 'get'>,
    private readonly serial: SerialRun,
    private readonly diagnostics: { warn(message: string): void },
    private readonly titled: (ferret: string, title: string) => Promise<void> = async () => undefined,
  ) {}

  async setFocus(
    ferret: string,
    task: TaskRef,
    title?: string,
    options?: { readonly anchor?: boolean },
  ): Promise<boolean> {
    if (!(await this.exists(ferret))) return false;
    const stored = JSON.stringify(task);
    const anchoring = options?.anchor === true;
    await this.write(
      ferret,
      `INSERT INTO focus_rows (${FOCUS_COLUMNS}) VALUES (?, ?, ?, NULL, NULL)
       ON CONFLICT (ferret) DO UPDATE SET task = excluded.task, skip_reason = NULL, skip_at = NULL${
         anchoring ? ', anchor = excluded.anchor' : ''
}`,
      [ferret, stored, anchoring ? stored : null],
    );
    if (title !== undefined) await this.titled(ferret, title).catch(() => undefined);
    return true;
  }

  async focusOf(ferret: string): Promise<TaskRef | null> {
    return refOf((await this.row(ferret))?.task ?? null);
  }

  async focusOfAll(): Promise<ReadonlyMap<string, TaskRef | null>> {
    const all = new Map<string, TaskRef | null>();
    let after = '';
    let page = PAGE;
    for (;;) {
      const rows = await this.db.read<FocusRow>(
        `SELECT ferret, task, anchor, skip_reason, skip_at FROM focus_rows WHERE ferret > ? ORDER BY ferret LIMIT ${page}`,
        [after],
      );
      if (!rows.ok) {
        if (rows.error.kind === 'too-large' && page > 1) {
          page = Math.max(1, Math.floor(page / 2));
          continue;
        }
        throw this.damaged('read', 'every ferret', refusalOf(rows.error));
      }
      for (const row of rows.value) all.set(row.ferret, refOf(row.task));
      const last = rows.value.at(-1);
      if (last === undefined || rows.value.length < page) return all;
      after = last.ferret;
    }
  }

  async anchorOf(ferret: string): Promise<TaskRef | null> {
    return refOf((await this.row(ferret))?.anchor ?? null);
  }

  async skip(ferret: string, skip: BoardSkip): Promise<boolean> {
    if (!(await this.exists(ferret))) return false;
    await this.write(
      ferret,
      `INSERT INTO focus_rows (${FOCUS_COLUMNS}) VALUES (?, NULL, NULL, ?, ?)
       ON CONFLICT (ferret) DO UPDATE SET skip_reason = excluded.skip_reason, skip_at = excluded.skip_at`,
      [ferret, skip.reason, skip.at],
    );
    return true;
  }

  async skipOf(ferret: string): Promise<BoardSkip | null> {
    const row = await this.row(ferret);
    return row?.skip_reason == null || row.skip_at == null ? null : { reason: row.skip_reason, at: row.skip_at };
  }

  private async exists(ferret: string): Promise<boolean> {
    const id = FerretIdSchema.safeParse(ferret);
    return id.success && (await this.ferrets.get(id.data).catch(() => undefined)) !== undefined;
  }

  private async row(ferret: string): Promise<FocusRow | undefined> {
    const rows = await this.db.read<FocusRow>(
      'SELECT ferret, task, anchor, skip_reason, skip_at FROM focus_rows WHERE ferret = ? LIMIT 1',
      [ferret],
    );
    if (!rows.ok) throw this.damaged('read', ferret, refusalOf(rows.error));
    return rows.value[0];
  }

  private damaged(what: 'read' | 'written', ferret: string, refusal: Error): BoardUnavailableError {
    const message = `the board's focus could not be ${what} for ${ferret}: ${refusal.message}`;
    this.diagnostics.warn(message);
    // A file another version wrote keeps its words; every other refusal is the fixed ones.
    return refusal instanceof BoardUnavailableError
      ? new BoardUnavailableError(message, refusal.message)
      : new BoardUnavailableError(message);
  }

  private async write(ferret: string, sql: string, params: readonly unknown[]): Promise<void> {
    await this.serial.run(SECTION, async () => {
      // Unique per call: a repeated request id is answered from the log and runs nothing.
      const key = `focus:${ferret}:${crypto.randomUUID()}`;
      const done = await this.db.mutate({
        request: { caller: SELF_CALLER, requestId: key, digest: requestDigest({ key }), result: 'null' },
        statements: [{ sql, params }],
      });
      if (!done.ok) throw this.damaged('written', ferret, refusalOf(done.error));
    });
  }
}
