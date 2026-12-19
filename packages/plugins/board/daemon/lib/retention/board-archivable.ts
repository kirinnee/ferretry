/**
 * WHAT THE BOARD OFFERS RETENTION (kernel `Archivable`, kind `task`; PLAN §7). Retention's runner (CORE-20) owns the
 * ages (`retention.yaml`, defaults 7 d to archive a closed task, 30 d after archiving to delete its history) and asks
 * for what is due; the board answers from its own indexes, a page of at most {@link RETENTION_PAGE} at a time (the
 * worker-db sweep chunk), and acts on ONE id per call:
 *
 * - `archive`: a closed or dropped task is stamped archived (`&F123` still opens it); an OPEN task is refused, so no
 *   caller can archive live work.
 * - `remove`: deletes an ARCHIVED task's history rows in transactions of at most {@link RETENTION_PAGE} rows; the task
 *   row stays. A task that is not archived is refused (`not_archived`).
 *
 * `due` takes a CUTOFF (core's answer, CORE-20a renames the parameter `now` → `cutoff`): the runner passes
 * `now − archiveAfter` (`deleteAfter` for delete). The board returns the tasks whose own time (`closed_at` to archive,
 * `archived_at` to delete) is at or before it, oldest first. It adds NO age of its own and never reads `retention.yaml`.
 * Only a task that is closed AND archived can lose its history. A write that reopens a task un-archives it (fix1 H1); a
 * write to a task that stays closed and archived restarts `archived_at` to now (B4b N1), so its history is kept a full
 * delete age after the LAST write. The board offers this to the kernel at start (`kernel.retention.offer`).
 */
import type { Archivable, RetentionAction, RetentionCandidate, RetentionOutcome } from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';
import type { RetentionStore } from './ports.ts';

/** Rows or candidates one call touches at most (the worker-db sweep chunk). */
const RETENTION_PAGE = 500;

export const boardTaskArchivable = (store: RetentionStore, now: () => string): Archivable => ({
  kind: 'task',
  due: async (action: RetentionAction, cutoff: Instant, limit: number): Promise<readonly RetentionCandidate[]> => {
    const page = Math.max(0, Math.min(limit, RETENTION_PAGE));
    if (page === 0) return [];
    const rows =
      action === 'archive'
        ? await store.dueToArchive(cutoff as string, page)
        : await store.dueToDelete(cutoff as string, page);
    return rows.map(row => ({ id: row.id, due: row.at as Instant }));
  },
  archive: async (id: string): Promise<RetentionOutcome> => {
    switch (await store.archiveCard({ id, at: now() })) {
      case 'archived':
      case 'already':
        return { done: true };
      case 'gone':
        return { done: false, why: 'gone', sentence: `${id} is not a task on this board` };
      case 'open':
        return { done: false, why: 'refused', sentence: `${id} is not closed, so it is not archived` };
    }
  },
  remove: async (id: string): Promise<RetentionOutcome> => {
    for (;;) {
      const purged = await store.purgeEvents({ id, limit: RETENTION_PAGE });
      if (purged === 'gone') return { done: false, why: 'gone', sentence: `${id} is not a task on this board` };
      if (purged === 'not_archived')
        return { done: false, why: 'not_archived', sentence: `${id} is not archived, so its history stays` };
      if (purged < RETENTION_PAGE) return { done: true };
    }
  },
});
