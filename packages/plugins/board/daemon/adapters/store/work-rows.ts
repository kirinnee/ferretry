/**
 * How a task's `work` block is kept in `board.sqlite` (Work wiring E1), apart from the `tasks` row:
 *
 * - **The spec TEXT has its own table**, `work_specs`, keyed by the task id. The task row's body holds the spec's summary
 *   (version, bytes, approval) and never the text, so a page of tasks costs the same whatever their specs weigh. Only a point
 *   read of one task adds the text back ({@link specTextOf}); a write that changes the spec carries the new text and the
 *   table is written in the SAME mutation as the row.
 * - **A topic is stored on a top task only.** A task that has a parent never keeps one: it reads its top task's. The body
 *   is written without it, so reparenting clears it at the storage boundary whatever the caller handed over.
 */
import type { Task, WorkBlock } from '../../../contract/index.ts';
import { BoardUnavailableError } from '../../lib/board/index.ts';

export const SELECT_SPEC_SQL = 'SELECT version, markdown FROM work_specs WHERE task_id = ? LIMIT 1';
const UPSERT_SPEC_SQL =
  'INSERT INTO work_specs (task_id, version, markdown) VALUES (?, ?, ?) ON CONFLICT (task_id) DO UPDATE SET version = excluded.version, markdown = excluded.markdown';
const DELETE_SPEC_SQL = 'DELETE FROM work_specs WHERE task_id = ?';

/** The block as the task row's body keeps it: no spec text, and no topic on a task that has a parent. */
export const storedWork = (task: Task): WorkBlock | undefined => {
  const work = task.work;
  if (work === undefined) return undefined;
  const { topic, spec, ...rest } = work;
  return {
    ...rest,
    ...(topic === undefined || task.parent !== null ? {} : { topic }),
    ...(spec === undefined ? {} : { spec: summaryOf(spec) }),
  };
};

const summaryOf = (spec: NonNullable<WorkBlock['spec']>): NonNullable<WorkBlock['spec']> => {
  const { markdown: _text, ...summary } = spec;
  return summary;
};

/**
 * The statements that keep `work_specs` in step with the task being written (`before` is what was read, with its text):
 * the new text when it changed, the row gone when the spec is, nothing when it is the same. A spec that moved to a new
 * version with no text is refused: the table would keep the old version's words under the new number.
 */
export const specStatements = (
  task: Task,
  before: Task | undefined,
): readonly { readonly sql: string; readonly params: readonly unknown[] }[] => {
  const spec = task.work?.spec;
  const was = before?.work?.spec;
  if (spec === undefined) return was === undefined ? [] : [{ sql: DELETE_SPEC_SQL, params: [task.id] }];
  if (spec.markdown === undefined) {
    if (was === undefined || was.version !== spec.version)
      throw new BoardUnavailableError(`a write to ${task.id} changed its spec without the spec's text`);
    return [];
  }
  if (was?.version === spec.version && was.markdown === spec.markdown) return [];
  return [{ sql: UPSERT_SPEC_SQL, params: [task.id, spec.version, spec.markdown] }];
};

/** The task with its spec text put back, when the stored text is the one its summary names; otherwise the task as it is. */
export const withSpecText = (
  task: Task,
  row: { readonly version: number; readonly markdown: string } | undefined,
): Task => {
  const spec = task.work?.spec;
  if (task.work === undefined || spec === undefined || row === undefined || row.version !== spec.version) return task;
  return { ...task, work: { ...task.work, spec: { ...spec, markdown: row.markdown } } };
};
