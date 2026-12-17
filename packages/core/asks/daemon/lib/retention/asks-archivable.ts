/**
 * WHAT ASKS OFFERS RETENTION (kernel `Archivable`, kind `ask`; PLAN §7, R1). The kernel's runner (CORE-20) owns the age
 * (`retention.yaml` `kinds.ask.archiveAfter`, default 7 d) and asks what is due; Asks answers from its own index, a page of at
 * most {@link RETENTION_PAGE} at a time, and acts on ONE id per call:
 *
 * - `archive`: an ANSWERED or DISMISSED ask is stamped `archived` and keeps only its last version. It leaves every default
 *   list; `^A12` / `A12` still opens it at any age. An OPEN ask is refused, so no caller can archive live work.
 * - `due('delete')` is always empty and `remove` is refused: asks are archived, never deleted (PLAN §7: delete is off).
 *
 * `due` takes a CUTOFF (the runner passes `now − archiveAfter`): the asks whose own time, `closed_at`, is at or before it,
 * oldest first. Asks adds no age of its own and never reads `retention.yaml`. Each real archive publishes `asks.v2.changed`
 * (views refresh) and `asks.v2.archived` (the agenda drops the rows it keeps for that ask).
 */
import type { Archivable, RetentionAction, RetentionCandidate, RetentionOutcome } from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';
import type { AskId } from '../../../contract/v2/index.ts';
import type { AsksRetentionStore } from './ports.ts';

/** Candidates one `due` call returns at most (the worker-db sweep chunk). */
export const RETENTION_PAGE = 500;

export interface AsksArchivableDeps {
  readonly store: AsksRetentionStore;
  readonly publish: {
    changed(payload: { readonly ask: AskId }): void;
    archived(payload: { readonly ask: AskId; readonly ferret?: string }): void;
  };
}

export const asksArchivable = (deps: AsksArchivableDeps): Archivable => {
  // The version each listed ask had when the job saw it: the archive carries it to its own update.
  const seen = new Map<string, number>();
  return {
    kind: 'ask',
    due: async (action: RetentionAction, cutoff: Instant, limit: number): Promise<readonly RetentionCandidate[]> => {
      if (action === 'delete') return [];
      const page = Math.max(0, Math.min(limit, RETENTION_PAGE));
      if (page === 0) return [];
      const rows = await deps.store.dueToArchive(cutoff as string, page);
      for (const row of rows) seen.set(row.id, row.version);
      return rows.map(row => ({ id: row.id, due: row.at as Instant }));
    },
    archive: async (id: string): Promise<RetentionOutcome> => {
      // Every attempt (the first and each retry the runner makes without listing again) carries the version the job LISTED: an ask that
      // moved needs a new listing. What the job never listed carries version 0, which no ask has: it is told `already`, `gone` or
      // `open` as ever, and is never archived on this word.
      const outcome = await deps.store.archive({ id, version: seen.get(id) ?? 0 });
      if (outcome.result !== 'moved') seen.delete(id);
      switch (outcome.result) {
        case 'archived': {
          const ask = id as AskId;
          deps.publish.changed({ ask });
          deps.publish.archived({ ask, ...(outcome.ferret === undefined ? {} : { ferret: outcome.ferret }) });
          return { done: true };
        }
        case 'already':
          return { done: true };
        case 'gone':
          return { done: false, why: 'gone', sentence: `${id} is not an ask on this machine` };
        case 'open':
          return { done: false, why: 'refused', sentence: `${id} is still open, so it is not archived` };
        case 'moved':
          return {
            done: false,
            why: 'in_use',
            sentence: `${id} changed after it was listed, so it is not archived now`,
          };
      }
    },
    remove: async (id: string): Promise<RetentionOutcome> => ({
      done: false,
      why: 'refused',
      sentence: `${id} is kept: asks are archived, never deleted`,
    }),
  };
};
