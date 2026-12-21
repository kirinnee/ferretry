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
import { ILL_FORMED_SPEC, specBytes, type Task, type WorkBlock, WorkSpecSchema } from '../../../contract/index.ts';
import { BoardError, BoardUnavailableError } from '../../lib/board/index.ts';

/**
 * The spec text as columns of the task's OWN point read: two subselects in the one statement, so the summary in the row and
 * the text beside it come from one snapshot, whatever commits between two statements.
 */
export const SPEC_COLUMNS =
  '(SELECT version FROM work_specs WHERE task_id = tasks.id) AS spec_version, (SELECT markdown FROM work_specs WHERE task_id = tasks.id) AS spec_markdown';

/** What a point read hands back of the spec table: both null when the task has no text row. */
export interface SpecText {
  readonly spec_version: number | null;
  readonly spec_markdown: string | null;
}
const UPSERT_SPEC_SQL =
  'INSERT INTO work_specs (task_id, version, markdown) VALUES (?, ?, ?) ON CONFLICT (task_id) DO UPDATE SET version = excluded.version, markdown = excluded.markdown';
/** Every version is kept as it was written, once: a plain INSERT, so a second write of one version is refused and never replaces it. */
const SNAPSHOT_SPEC_SQL = 'INSERT INTO work_spec_versions (task_id, version, markdown, at) VALUES (?, ?, ?, ?)';
const DELETE_SPEC_SQL = 'DELETE FROM work_specs WHERE task_id = ?';
/**
 * The version about to be replaced or removed, kept as it stands when no snapshot of it exists yet (a spec stored before the
 * history table was appended has none). IGNORE, never REPLACE: a snapshot already written stays exactly as it was.
 */
const SNAPSHOT_OUTGOING_SQL =
  'INSERT OR IGNORE INTO work_spec_versions (task_id, version, markdown, at) SELECT task_id, version, markdown, ? FROM work_specs WHERE task_id = ?';

/** When the outgoing version was written, as far as the task knows: its newest `spec-written` event, else when the task began. */
const outgoingAt = (before: Task | undefined): string =>
  before?.history.findLast(event => event.type === 'spec-written')?.at ?? before?.createdAt ?? '';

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
  const keepOutgoing = (): readonly { readonly sql: string; readonly params: readonly unknown[] }[] =>
    was === undefined ? [] : [{ sql: SNAPSHOT_OUTGOING_SQL, params: [outgoingAt(before), task.id] }];
  if (spec === undefined)
    return was === undefined ? [] : [...keepOutgoing(), { sql: DELETE_SPEC_SQL, params: [task.id] }];
  if (spec.markdown === undefined) {
    if (was === undefined || was.version !== spec.version)
      throw new BoardUnavailableError(`a write to ${task.id} changed its spec without the spec's text`);
    // A summary alone must still describe the text that is stored: its size is derived from that text, never taken on trust.
    if (was.markdown === undefined)
      throw new BoardError(
        'invalid',
        `&${task.id} has no stored text for spec version ${spec.version}, so its summary cannot be checked`,
      );
    const stored = specBytes(was.markdown);
    if (stored !== spec.bytes)
      throw new BoardError(
        'invalid',
        `&${task.id} names a spec of ${spec.bytes} bytes, but the stored text of version ${spec.version} is ${stored} bytes`,
      );
    return [];
  }
  if (!spec.markdown.isWellFormed()) throw new BoardError('invalid', `&${task.id}: ${ILL_FORMED_SPEC}`);
  if (was?.version === spec.version && was.markdown === spec.markdown) return [];
  return [
    // The version being replaced is kept first, in this same transaction, so a spec stored before the history table existed
    // is not lost by its first rewrite.
    ...keepOutgoing(),
    { sql: UPSERT_SPEC_SQL, params: [task.id, spec.version, spec.markdown] },
    // The version that now stands is also kept for good, written WITH the task, so no change of mind loses the text it replaces.
    {
      sql: SNAPSHOT_SPEC_SQL,
      params: [task.id, spec.version, spec.markdown, task.history.at(-1)?.at ?? task.createdAt],
    },
  ];
};

/**
 * The task with its spec text put back from the same snapshot as its row, or `undefined` when the two cannot be one spec:
 * the text row is missing, is another version, or its size is not the summary's. The reconstructed spec is parsed with the
 * spec's own schema, so a task is never served with a summary that disagrees with the words beside it.
 */
export const withSpecText = (task: Task, text: SpecText): Task | undefined => {
  const spec = task.work?.spec;
  if (task.work === undefined || spec === undefined) return task;
  if (text.spec_version !== spec.version || text.spec_markdown === null) return undefined;
  const whole = WorkSpecSchema.safeParse({ ...spec, markdown: text.spec_markdown });
  return whole.success ? { ...task, work: { ...task.work, spec: whole.data } } : undefined;
};
