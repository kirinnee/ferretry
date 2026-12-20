/**
 * The paging of the "tasks at these stages" read (Work wiring W2 fix 1). Pure of storage: the port gives one page of rows after
 * an id key and joins rows into tasks. A page the store calls too large is retried with half as many rows, and a single row too
 * large to read refuses the whole read, never a partial answer.
 */
import type { Task } from '../../../contract/index.ts';
import { BoardUnavailableError } from '../board/index.ts';

/** Rows one call reads at first; halved on `too-large`. */
const PAGE = 25;

export interface WorkAtPort<Row extends { readonly idk: string }> {
  /** The next `limit` rows after the id key `after` (`''` is the start), or `'too-large'` when they would not fit one read. */
  readonly rows: (after: string, limit: number) => Promise<readonly Row[] | 'too-large'>;
  readonly join: (rows: readonly Row[]) => Promise<readonly Task[]>;
}

export async function readWorkAt<Row extends { readonly idk: string }>(
  port: WorkAtPort<Row>,
): Promise<readonly Task[]> {
  const found: Task[] = [];
  let after = '';
  let limit = PAGE;
  for (;;) {
    const batch = await port.rows(after, limit);
    if (batch === 'too-large') {
      if (limit === 1) throw new BoardUnavailableError('a task is too large to read');
      limit = Math.max(1, Math.floor(limit / 2));
      continue;
    }
    const tasks = await port.join(batch);
    if (tasks.length !== batch.length) throw new BoardUnavailableError('a Work row could not be read whole');
    found.push(...tasks);
    const last = batch.at(-1);
    if (last === undefined || batch.length < limit) return found;
    after = last.idk;
  }
}
