import type { SessionIndex } from '../../lib/ports.ts';
import type { SessionId } from '../../lib/session-id.ts';
import { planIndexRebuild, type SessionSource } from '../../lib/storage/rebuild.ts';
import type { IndexedSession, JournalProblem } from '../../lib/storage-types.ts';

/**
 * THE REGULAR CHECK WRITES ONLY THE ROWS THAT CHANGED.
 *
 * The check compares every listed session's documents with its index row once a minute. It used to write each row again,
 * changed or not, and each in its own commit, without handing the loop back: with 306 sessions in the list the whole
 * daemon stood still for 0.9 to 2.3 s, every minute. Now a row equal to what the index file holds is not written, those
 * that differ go in one commit a bundle, and the loop runs between two bundles.
 *
 * A bundle that is refused is rolled back whole, so its old rows stay. Its rows are then tried one by one: a single row
 * the file refuses is named and skipped, and does not hold up the others. What was not written, the next check finds.
 */
export const REFRESH_BUNDLE = 100;

/** A session's row as its documents give it now; its event pointers are not part of it. */
export function metadataRow(source: SessionSource): {
  readonly session: IndexedSession;
  readonly problems: readonly JournalProblem[];
} {
  const plan = planIndexRebuild([source]);
  // a source always plans exactly one session
  const session = plan.sessions[0] as IndexedSession;
  return { session, problems: plan.problems.filter(problem => problem.file !== source.journal?.file) };
}

/** What a check says of a session it could not bring up to date. */
export function skippedSession(id: SessionId, error: unknown): JournalProblem {
  return {
    file: id,
    line: 0,
    byteOffset: 0,
    message: `session ${id} failed to reconcile and was skipped: ${error instanceof Error ? error.message : String(error)}`,
  };
}

export interface RefreshedRows {
  readonly sessionCount: number;
  readonly eventCount: number;
  readonly problems: readonly JournalProblem[];
  readonly failedSessionIds: readonly SessionId[];
}

/** `seen` is the index file's rows as they were BEFORE the sources were read: a row that moved since is left alone. */
export async function refreshChangedRows(
  index: SessionIndex,
  sources: readonly SessionSource[],
  seen: ReadonlyMap<string, IndexedSession>,
  yieldToLoop: () => Promise<void>,
): Promise<RefreshedRows> {
  const problems: JournalProblem[] = [];
  const failedSessionIds: SessionId[] = [];
  let sessionCount = 0;
  let eventCount = 0;
  const write = (some: readonly SessionSource[]): void => {
    const rows = some.map(source => ({ ...metadataRow(source), seen: seen.get(source.id) }));
    index.refreshChanged(rows);
    const events = rows.reduce((total, row) => total + index.countEvents(row.session.id), 0);
    sessionCount += rows.length;
    eventCount += events;
    problems.push(...rows.flatMap(row => row.problems));
  };
  for (let at = 0; at < sources.length; at += REFRESH_BUNDLE) {
    if (at > 0) await yieldToLoop();
    const bundle = sources.slice(at, at + REFRESH_BUNDLE);
    try {
      write(bundle);
    } catch {
      for (const source of bundle) {
        try {
          write([source]);
        } catch (error) {
          failedSessionIds.push(source.id);
          problems.push(skippedSession(source.id, error));
        }
      }
    }
  }
  return { sessionCount, eventCount, problems, failedSessionIds };
}
