/**
 * What a write to a task does to the TREE it sits in (Work wiring E1): its depth is capped, and a change of topic or parent
 * tells every task below it. Both are STATEMENTS inside the write's own worker transaction, never reads made beforehand:
 * the worker runs one transaction at a time, so two writes that each look fine alone cannot both commit a tree that is too
 * deep together (a check made before the write would see neither of them).
 *
 * - **Depth**: a task tree is at most {@link MAX_TREE_DEPTH} edges from its top task to its deepest task, the bound every
 *   read of a task's ancestors already walks to, so a topic always resolves inside it. The guard counts the written task's
 *   ancestors (as the transaction now holds them) and the height of what hangs below it, and changes no row when the sum
 *   passes the limit: the write answers `stale` at that statement and the whole transaction, the task row included, rolls
 *   back. It is checked only when the task's parent changes (a create included), so a tree stored before the cap is never
 *   refused for an unrelated write.
 * - **Invalidation**: a topic is read through the top task, so moving a top task's topic or putting a task under another
 *   changes the topic of every task below it without a write to any of them. The same transaction marks those tasks
 *   changed (`changes` rows, written beside the task's own mark), so a delta reader names them and fetches their new view.
 *   The marks are bounded: more than the delta reader's own bound only has to be more than it takes, which makes it answer a
 *   reset.
 */
import type { DbResult } from '@ferretry/kernel/worker-db';
import { type Task, type TaskId, MAX_FIND_DELTA, topicKey } from '../../../contract/index.ts';
import { BoardError, BoardUnavailableError } from '../../lib/board/index.ts';
import type { BoardDb } from './lazy-db.ts';

/** Edges from a top task to its deepest task, at most: the ancestor walk of a read (`neighbourhood`). */
const MAX_TREE_DEPTH = 64;

/** Ancestors a read walks up from a task: one indexed read a level, and a chain longer than this has no readable top (no topic). */
const MAX_ANCESTOR_WALK = 1000;

/** Nodes from a task up to its top, itself included; the walk is capped one past the limit, so a loop ends too. */
const CHAIN_UP = `up(id, parent, n) AS (
  SELECT id, parent, 1 FROM tasks WHERE id = ?
  UNION ALL SELECT t.id, t.parent, up.n + 1 FROM tasks t JOIN up ON t.id = up.parent WHERE up.n <= ${MAX_TREE_DEPTH + 1}
)`;

/** Edges from a task down to its deepest descendant (0: none), capped one past the limit. */
const BELOW = `below(id, n) AS (
  SELECT id, 1 FROM tasks WHERE parent = ?
  UNION ALL SELECT t.id, below.n + 1 FROM tasks t JOIN below ON t.parent = below.id WHERE below.n <= ${MAX_TREE_DEPTH + 1}
)`;

const CHAIN_UP_SQL = `WITH RECURSIVE ${CHAIN_UP} SELECT max(n) AS n FROM up`;
const HEIGHT_SQL = `WITH RECURSIVE ${BELOW} SELECT max(n) AS n FROM below`;

/** Changes no row (so the statement answers `stale`) when the task's tree, as the transaction holds it, is too deep. */
const DEPTH_GUARD_SQL = `WITH RECURSIVE ${CHAIN_UP}, ${BELOW}
  UPDATE tasks SET version = version WHERE id = ? AND coalesce((SELECT max(n) FROM up), 1) - 1 + coalesce((SELECT max(n) FROM below), 0) <= ${MAX_TREE_DEPTH}`;

/** The entity a task's change mark names (the one the store's own mark of the task uses). */
const CHANGE_ENTITY = 'card';

/** A change mark for every task below a task (one past the delta reader's bound is enough to make it reset). */
const MARK_BELOW_SQL = `WITH RECURSIVE ${BELOW}
  INSERT INTO changes (entity, id, tombstone, at) SELECT DISTINCT ?, id, 0, ? FROM below LIMIT ${MAX_FIND_DELTA + 1}`;

/** The topic a task holds on its own: only a top task has one. */
export const ownTopic = (task: Task | undefined): string | null =>
  task === undefined || task.parent !== null || task.work?.topic === undefined ? null : topicKey(task.work.topic);

export const parentKey = (task: Task | undefined): string | null =>
  task?.parent == null ? null : `${task.parent.machineId ?? ''}/${task.parent.id}`;

interface TreeStatement {
  readonly sql: string;
  readonly params: readonly unknown[];
  readonly expectChanges?: number;
}

/** The tree statements of one write, and which of them (by position in `statements`) is the depth guard. */
export interface TreeStatements {
  readonly statements: readonly TreeStatement[];
  /** The depth guard's position in the WHOLE mutation (the `offset` plus its place here), or `undefined` when the write does not move the parent. */
  readonly depthAt: number | undefined;
}

export class WorkTree {
  constructor(
    private readonly db: BoardDb,
    /** The parent's id when it is on this machine (the one a row can name), else `undefined`. */
    private readonly localParent: (task: Task) => string | undefined,
    /** The injected clock's instant, stamped on the marks. */
    private readonly now: () => string,
  ) {}

  /**
   * The statements that guard and mark the write of `task` (over `before`, undefined for a new one). They run AFTER the
   * task's own row is written, in the same transaction, so they see the tree the write makes.
   */
  statements(task: Task, before: Task | undefined, offset: number): TreeStatements {
    const parentMoved = parentKey(task) !== parentKey(before);
    const guard: TreeStatement[] =
      parentMoved && this.localParent(task) !== undefined
        ? [{ sql: DEPTH_GUARD_SQL, params: [task.id, task.id, task.id], expectChanges: 1 }]
        : [];
    const marks: TreeStatement[] =
      before !== undefined && (parentMoved || ownTopic(task) !== ownTopic(before))
        ? [{ sql: MARK_BELOW_SQL, params: [task.id, CHANGE_ENTITY, Date.parse(this.now())] }]
        : [];
    return { statements: [...guard, ...marks], depthAt: guard.length === 0 ? undefined : offset };
  }

  /** When the mutation's answer is the depth guard missing (`depthAt`), throws the sentence naming the limit and what the write would have made. */
  async refuse(sent: DbResult<unknown>, task: Task, depthAt: number | undefined): Promise<void> {
    if (sent.ok || sent.error.kind !== 'stale' || depthAt === undefined || sent.error.statement !== depthAt) return;
    const parent = this.localParent(task);
    if (parent === undefined)
      throw new BoardUnavailableError('a task tree guard failed for a task with no local parent');
    const above = Number((await this.read(CHAIN_UP_SQL, parent))[0]?.n ?? 0);
    const below = Number((await this.read(HEIGHT_SQL, task.id))[0]?.n ?? 0);
    // `above` counts the parent and its ancestors: the task sits that many edges under its top task.
    throw new BoardError(
      'invalid',
      `&${task.id} cannot sit under &${parent}: a task tree is at most ${MAX_TREE_DEPTH} levels deep, and this would make it ${above + below}. Put it under a task nearer the top.`,
    );
  }

  /**
   * Adds the ancestors of `card` to `seen`, nearest first: the parent chain on this machine, one indexed read per level.
   * A tree stored before the depth cap can be deeper than a new one may be, so the walk reaches its top however deep it
   * is (to {@link MAX_ANCESTOR_WALK}); a loop ends it, and a chain that never reaches a top has no topic (`effectiveTopicOf`).
   */
  async walkUp(
    card: Task,
    seen: Map<TaskId, Task>,
    many: (ids: readonly TaskId[]) => Promise<readonly Task[]>,
  ): Promise<void> {
    let parent = this.localParent(card) as TaskId | undefined;
    for (let depth = 0; parent !== undefined && !seen.has(parent) && depth < MAX_ANCESTOR_WALK; depth += 1) {
      const up = (await many([parent]))[0];
      if (up === undefined) break;
      seen.set(up.id, up);
      parent = this.localParent(up) as TaskId | undefined;
    }
  }

  private async read(sql: string, id: string): Promise<readonly Record<string, unknown>[]> {
    const rows = await this.db.read<Record<string, unknown>>(sql, [id]);
    if (!rows.ok)
      throw BoardUnavailableError.fromFailure(rows.error, `the task tree could not be read (${rows.error.kind})`);
    return rows.value;
  }
}
