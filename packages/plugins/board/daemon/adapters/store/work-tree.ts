/**
 * What a write to a task does to the TREE it sits in (Work wiring E1): its depth is capped, and a change of topic or parent
 * tells every task below it.
 *
 * - **Depth**: a task tree is at most {@link MAX_TREE_DEPTH} edges from its top task to its deepest task, the bound every
 *   read of a task's ancestors already walks to, so a topic always resolves inside it. A write that would put a task (and
 *   what hangs below it) deeper is refused with the sentence naming the limit. It is checked only when the task's parent
 *   changes, so a tree stored before the cap is never refused for an unrelated write.
 * - **Invalidation**: a topic is read through the top task, so moving a top task's topic or putting a task under another
 *   changes the topic of every task below it without a write to any of them. The write marks those tasks changed in the
 *   same mutation, so a delta reader names them and fetches their new view. The marks are bounded: more than the delta
 *   reader's own bound only has to be more than it takes, which makes it answer a reset.
 */
import { type Task, MAX_FIND_DELTA, topicKey } from '../../../contract/index.ts';
import { BoardError, BoardUnavailableError } from '../../lib/board/index.ts';
import type { BoardDb } from './lazy-db.ts';

/** Edges from a top task to its deepest task, at most: the ancestor walk of a read (`neighbourhood`). */
export const MAX_TREE_DEPTH = 64;

/** Nodes from a task up to its top, itself included; the walk is capped one past the limit, so a loop ends too. */
const CHAIN_UP_SQL = `WITH RECURSIVE up(id, parent, n) AS (
  SELECT id, parent, 1 FROM tasks WHERE id = ?
  UNION ALL SELECT t.id, t.parent, up.n + 1 FROM tasks t JOIN up ON t.id = up.parent WHERE up.n <= ${MAX_TREE_DEPTH + 1}
) SELECT max(n) AS n FROM up`;

/** Edges from a task down to its deepest descendant (0: none), capped one past the limit. */
const HEIGHT_SQL = `WITH RECURSIVE below(id, n) AS (
  SELECT id, 1 FROM tasks WHERE parent = ?
  UNION ALL SELECT t.id, below.n + 1 FROM tasks t JOIN below ON t.parent = below.id WHERE below.n <= ${MAX_TREE_DEPTH + 1}
) SELECT max(n) AS n FROM below`;

const DESCENDANTS_SQL = `WITH RECURSIVE below(id, n) AS (
  SELECT id, 1 FROM tasks WHERE parent = ?
  UNION ALL SELECT t.id, below.n + 1 FROM tasks t JOIN below ON t.parent = below.id WHERE below.n <= ${MAX_TREE_DEPTH + 1}
) SELECT DISTINCT id FROM below LIMIT ${MAX_FIND_DELTA + 1}`;

/** The topic a task holds on its own: only a top task has one. */
const ownTopic = (task: Task | undefined): string | null =>
  task === undefined || task.parent !== null || task.work?.topic === undefined ? null : topicKey(task.work.topic);

const parentKey = (task: Task | undefined): string | null =>
  task?.parent == null ? null : `${task.parent.machineId ?? ''}/${task.parent.id}`;

export type ChangeMark = { readonly entity: 'card'; readonly id: string; readonly tombstone: false };

export class WorkTree {
  constructor(
    private readonly db: BoardDb,
    /** The parent's id when it is on this machine (the one a row can name), else `undefined`. */
    private readonly localParent: (task: Task) => string | undefined,
  ) {}

  /**
   * Admits the write of `task` (over `before`, undefined for a new one): refuses a tree that gets too deep, and returns the
   * change marks of the tasks below it whose topic this write moved.
   */
  async admit(task: Task, before: Task | undefined): Promise<readonly ChangeMark[]> {
    const parentMoved = parentKey(task) !== parentKey(before);
    if (parentMoved) await this.requireDepth(task);
    if (before === undefined || !(parentMoved || ownTopic(task) !== ownTopic(before))) return [];
    const below = await this.read(DESCENDANTS_SQL, task.id);
    return below.map(row => ({ entity: 'card', id: String(row.id), tombstone: false }));
  }

  private async requireDepth(task: Task): Promise<void> {
    const parent = this.localParent(task);
    if (parent === undefined) return;
    const above = Number((await this.read(CHAIN_UP_SQL, parent))[0]?.n ?? 0);
    const below = Number((await this.read(HEIGHT_SQL, task.id))[0]?.n ?? 0);
    // `above` counts the parent and its ancestors: the task sits that many edges under its top task.
    if (above + below > MAX_TREE_DEPTH)
      throw new BoardError(
        'invalid',
        `&${task.id} cannot sit under &${parent}: a task tree is at most ${MAX_TREE_DEPTH} levels deep, and this would make it ${above + below}. Put it under a task nearer the top.`,
      );
  }

  private async read(sql: string, id: string): Promise<readonly Record<string, unknown>[]> {
    const rows = await this.db.read<Record<string, unknown>>(sql, [id]);
    if (!rows.ok) throw new BoardUnavailableError(`the task tree could not be read (${rows.error.kind})`);
    return rows.value;
  }
}
