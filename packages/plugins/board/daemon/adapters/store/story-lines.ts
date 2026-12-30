/**
 * Lines the daemon itself wrote into a task's story, found by their words over ALL of the story: a task that is read plainly brings its newest few alone, so a
 * line with seven notes after it would look as if it had never been written. Both statements walk one task's own rows (the primary key).
 */
import type { TaskId } from '../../../contract/index.ts';
import type { BoardDb } from './lazy-db.ts';
import { refusalOf } from './sqlite-task-store.ts';

const MINE = "card_id = ? AND kind = 'note' AND who = 'daemon' AND at >= ?";
export const LINE_AT_SQL = `SELECT at FROM card_events WHERE ${MINE} AND text = ? ORDER BY seq LIMIT 1`;
export const LINE_LIKE_SQL = `SELECT at FROM card_events WHERE ${MINE} AND substr(text, 1, length(?)) = ? AND substr(text, max(1, length(text) - length(?) + 1)) = ? ORDER BY seq LIMIT 1`;

export class StoryLines {
  constructor(private readonly db: Pick<BoardDb, 'read'>) {}

  /** When exactly this line was first written since then, in milliseconds. */
  async at(task: TaskId, text: string, since: string): Promise<number | undefined> {
    return await this.first(LINE_AT_SQL, [task, since, text]);
  }

  /** Whether a line that begins and ends in these words was written since then. */
  async has(task: TaskId, line: { readonly begins: string; readonly ends: string }, since: string): Promise<boolean> {
    const { begins, ends } = line;
    return (await this.first(LINE_LIKE_SQL, [task, since, begins, begins, ends, ends])) !== undefined;
  }

  private async first(sql: string, params: readonly unknown[]): Promise<number | undefined> {
    const rows = await this.db.read<{ at: string }>(sql, params);
    if (!rows.ok) throw refusalOf(rows.error);
    const [row] = rows.value;
    return row === undefined ? undefined : Date.parse(row.at);
  }
}
