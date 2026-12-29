/**
 * THE SESSION ARCHIVE, MOUNTED (U6): finished autonomous ferrets leave the live set, and the people who asked can still
 * read them (docs/session-archive.md). Today's `createSessionArchive` over `DaemonStorage`, run by one kernel job.
 *
 * ON BY DEFAULT (CORE-21): an autonomous ferret that ended 72 hours ago leaves memory. WHEN is no setting of ours: the kernel's
 * retention runner (CORE-20) reads `retention.yaml` and asks `due('archive', cutoff, limit)`, then `archive(id)`. An archived
 * ferret keeps its row in the lineage
 * index, so what it started and who started it are unchanged; its full record is read by id from disk and a write revives it.
 *
 * FAIL SAFE, because archiving hides sessions:
 *   - `off` stops the pass; what is already archived stays readable either way.
 *   - Board and Agenda each say what keeps a ferret live (`ArchiveKeeps`, a hook Ferrets offers because core imports no
 *     plugin). While EITHER has not contributed its half, no pass runs; and a source that fails keeps every ferret it was
 *     asked about. An absent answer is "keep live", never "archive".
 *   - EVERY ANSWER IS PARSED HERE, at the Ferrets boundary: an answer of the wrong shape (a task list that is not a list,
 *     an owner that is not a ferret id, a `dropped` that is not a boolean, an open-item answer that is not a boolean),
 *     one that throws, and one that does not come within {@link ARCHIVE_ANSWER_TIMEOUT_MS} all read as "unreadable",
 *     which keeps every ferret it was asked about. Nothing a source says is coerced.
 *   - A ferret the daemon still holds running is never archived, and the rule itself keeps every interactive ferret, every
 *     unfinished one, every one with no end time and every lead with a child still live.
 *   - Nothing moves: archiving writes one registry document, and only a WRITE to a session revives it. A read here
 *     (`list`, `count`) writes nothing.
 *
 * THE TIMER is the kernel's: one retention job ticks every minute and asks only for what is due (an indexed query), so this
 * module owns no timer, no pass and no setting.
 */
import type { Archivable, Log, RetentionCandidate, RetentionOutcome } from '@ferretry/kernel/contract';
import { epochMs, instantFromEpochMs } from '@ferretry/std';
import { z } from 'zod';
import {
  ArchiveCardStandingsSchema,
  type ArchiveKeepSource,
  type FerretId,
  type FerretState,
} from '../../contract/index.ts';
import { createSessionArchive, type SessionArchive } from '../adapters/session/archive/session-archive.ts';
import type { DaemonStorage } from '../adapters/storage/session-storage.ts';
import type { LineageIndex, LineageRow } from '../lib/registry/lineage-index.ts';
import type { LineageStore } from '../lib/registry/lineage-store.ts';
import type { FerretRegistry } from '../lib/registry/registry.ts';
import type { SessionArchiveSubsystem } from '../lib/runtime/mounts/session-archive.ts';
import { ARCHIVE_PASS_LIMIT_DEFAULT } from '../lib/session/archive/index.ts';
import type { LaneCategory, OpenTaskStanding } from '../lib/session/peers/board.ts';
import type { SessionId } from '../lib/session-id.ts';

/** How long Board or Agenda has to answer one question; an answer that does not come in time keeps the ferret. */
export const ARCHIVE_ANSWER_TIMEOUT_MS = 10_000;
/** How long ONE whole keeps check has, however many ferrets it asks about; past it every ferret asked about is kept. */
export const ARCHIVE_KEEPS_DEADLINE_MS = 10_000;

/** Agenda's answer: a boolean, and nothing that merely reads as one. */
const OpenItemAnswerSchema = z.boolean();

const LANES: ReadonlySet<string> = new Set<LaneCategory>([
  'backlog',
  'active',
  'review',
  'shipped',
  'verify',
  'closed',
]);

/**
 * Whether the LIVE list leaves a ferret out: only one the archive took AND the record holds stopped. A ferret in any
 * other state (starting, working, idle) is running, so it is listed whatever the archive flag says: an adopted live pane
 * writes only the record, and a revival's document write may still be on its way.
 */
export const hiddenFromLiveList = (state: FerretState, archived: boolean): boolean => archived && state === 'stopped';

/** A task as the keep rule reads it. A lane category Ferrets does not know reads as unknown, which is "in flight". */
const standing = (task: z.output<typeof ArchiveCardStandingsSchema>[number]): OpenTaskStanding => ({
  owner: task.owner,
  assignee: task.assignee,
  dropped: task.dropped === true ? 'dropped' : null,
  category: task.category !== undefined && LANES.has(task.category) ? (task.category as LaneCategory) : undefined,
});

/** Makes the kind's brake from its own `due`: whether the setting may delete on this pass. */
export type DeleteBrake = (due: Archivable['due']) => NonNullable<Archivable['mayDeleteBySetting']>;

export interface ArchiveDeps {
  readonly storage: DaemonStorage;
  /** The lineage index: who is due by end time and who has live helpers, from memory and one indexed query. */
  readonly lineage: { readonly index: LineageIndex; readonly store: Pick<LineageStore, 'due' | 'dueDelete'> };
  /** Ferrets that left the live set: their records leave memory and `FerretChanged` `archived` is announced. */
  readonly archived: (ids: readonly string[]) => Promise<readonly string[]>;
  /** Removes one archived ferret for good (CORE-20, `ferretRemover`): inside its own lane, re-checked, tombstoned. */
  readonly remove: (id: string) => Promise<RetentionOutcome>;
  /** What stands between the setting `deleteAfter` and the first ferret it deletes (`DeleteWarning`). */
  readonly warning: DeleteBrake;
  /** The archived ferrets the owner keeps, by id. */
  readonly kept: () => Promise<Readonly<Record<string, unknown>>>;
  readonly nowMs: () => number;
  /** The ferrets the owner pinned. */
  readonly pinned: () => Promise<ReadonlyMap<string, string>>;
  /** What Board and Agenda contributed (`ArchiveKeeps`), asked afresh each time: a plugin may stop. */
  readonly keeps: () => readonly ArchiveKeepSource[];
  /** Whether the daemon still holds this ferret as running. */
  readonly isLive: (ferret: string) => boolean;
  /** Settles when the lineage index is loaded and the store has let go of its rows; a pass never runs before it. */
  readonly loaded: () => Promise<unknown>;
  readonly yieldToLoop: () => Promise<void>;
  readonly directory: (id: SessionId) => string;
  /** Runs `fire` once after `delayMs` (the kernel clock), and answers how to cancel it: the bound on each answer. */
  readonly after: (delayMs: number, fire: () => void) => () => void;
  readonly log: Log;
  /** The most ferrets one commit carries; default {@link ARCHIVE_PASS_LIMIT_DEFAULT}. */
  readonly passLimit?: number;
}

export interface MountedArchive {
  /** The routes' view: count and list always, and `run` only while a pass may run. */
  readonly subsystem: SessionArchiveSubsystem;
  /** The `ferret` kind the kernel's retention runner drives (CORE-20): due from the lineage index, archive and remove one by id. */
  readonly archivable: Archivable;
}

/**
 * One answer from a source, parsed and time-boxed: a throw, a parse failure and a late answer all REJECT, which the keep
 * rule reads as "unreadable, keep". The timer is cancelled as soon as the answer settles.
 */
async function answer<T>(
  deps: Pick<ArchiveDeps, 'after'>,
  what: string,
  schema: z.ZodType<T>,
  ask: () => Promise<unknown>,
): Promise<T> {
  let cancel: (() => void) | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    cancel = deps.after(ARCHIVE_ANSWER_TIMEOUT_MS, () => reject(new Error(`${what} did not answer in time`)));
  });
  try {
    const raw = await Promise.race([Promise.resolve().then(ask), late]);
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw new Error(`${what} answered something that is not an answer`);
    return parsed.data;
  } finally {
    cancel?.();
  }
}

export function buildArchive(deps: ArchiveDeps): MountedArchive {
  const boards = () => deps.keeps().filter(source => source.kind === 'board');
  const agendas = () => deps.keeps().filter(source => source.kind === 'agenda');
  const sources = {
    pinned: deps.pinned,
    board: async (): Promise<readonly OpenTaskStanding[]> => {
      const asked = boards();
      // Nobody answers for the tasks: the archive reads that as "board unreadable" and keeps every ferret.
      if (asked.length === 0) throw new Error('no board is wired to say which ferrets are on an open task');
      const answers = await Promise.all(
        asked.map(
          async source => await answer(deps, 'the board', ArchiveCardStandingsSchema, async () => await source.cards()),
        ),
      );
      return answers.flat().map(standing);
    },
    hasOpenAgendaItem: async (id: string): Promise<boolean> => {
      const asked = agendas();
      if (asked.length === 0) throw new Error('no agenda is wired to say which ferrets have an open item');
      const answers = await Promise.all(
        asked.map(
          async source =>
            await answer(
              deps,
              'the agenda',
              OpenItemAnswerSchema,
              async () => await source.hasOpenItem(id as FerretId),
            ),
        ),
      );
      return answers.some(open => open);
    },
    isLive: deps.isLive,
  };
  const build = (afterMs: number | undefined): SessionArchive =>
    createSessionArchive({
      directory: deps.directory,
      storage: deps.storage,
      lineage: deps.lineage,
      archived: deps.archived,
      clock: { nowMs: deps.nowMs },
      afterMs,
      passLimit: deps.passLimit ?? ARCHIVE_PASS_LIMIT_DEFAULT,
      sources,
      yieldToLoop: deps.yieldToLoop,
      after: deps.after,
      keepsDeadlineMs: ARCHIVE_KEEPS_DEADLINE_MS,
      log: deps.log,
    });
  // The read side never archives: it is built with archiving off, so the routes can neither start nor revive a thing.
  const reading = build(undefined).subsystem;
  // The runner decided the AGE (it asked the index for what is due by its cutoff), so the archive's own age rule is 0: every
  // other rule (running, pinned, on a task, an open item, a live helper, interactive, unfinished) still holds.
  let archiving: SessionArchive | undefined;
  /** Whether Board AND Agenda have both answered for their half: the only condition an archive may run under. */
  const answered = (): boolean => boards().length > 0 && agendas().length > 0;

  const archivable = ferretArchivable({
    warning: deps.warning,
    kept: deps.kept,
    lineage: deps.lineage,
    remove: deps.remove,
    archiveOne: async id => {
      if (!answered()) return false;
      await deps.loaded();
      archiving ??= build(0);
      return (await archiving.archiveOne?.(id)) === true;
    },
  });
  return { subsystem: reading, archivable };
}

/**
 * Ferrets that left the live set leave memory, in the order the security of it needs: the row that says "archived" (and what it
 * keeps) is ALREADY COMMITTED to the lineage database (the session store archives through the index and waits for the commit,
 * CORE-20b); only then is the record evicted and the change announced. A crash in between leaves the ferret flagged archived and
 * still on disk, which the next boot skips and reads by id; never evicted and unmarked. Answers the ferrets that really left memory.
 */
export function evictArchived(deps: {
  readonly registry: Pick<FerretRegistry, 'lineage' | 'evict' | 'get'>;
  /** Takes a ferret back out of the archive (what a write does), so a kept or revived one is live in every place. */
  readonly retain: (ferret: string) => Promise<void>;
  readonly announce: (ferret: FerretId, state: FerretState) => void;
  readonly log: Pick<Log, 'warn'>;
}): (ids: readonly string[]) => Promise<readonly string[]> {
  return async ids => {
    // An id that already left memory (archived, not held) is checked again below but never announced a second time.
    const evicted = new Set(
      ids.filter(
        id => deps.registry.lineage.isArchived(id as FerretId) && deps.registry.get(id as FerretId) === undefined,
      ),
    );
    // The commit took time: a resume or prompt may have put the record back meanwhile (that resets the row to not archived
    // and holds it running). Every id is checked AGAIN, right before it leaves; one that is no longer a stopped, archived
    // ferret is kept live and the archive let go of it.
    const left: string[] = [];
    for (const id of ids) {
      const ferret = id as FerretId;
      const held = deps.registry.get(ferret);
      const still = deps.registry.lineage.isArchived(ferret) && (held === undefined || held.state === 'stopped');
      if (!still) {
        deps.registry.lineage.setArchived(ferret, false);
        // One id that cannot be put back never stops the others: it stays held and the pass says so once for it.
        await deps.retain(id).catch((error: unknown) =>
          deps.log.warn('a ferret kept live could not be put back in the session store archive; the pass goes on', {
            ferret: id,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
        continue;
      }
      if (evicted.has(id)) continue;
      const state = deps.registry.lineage.get(ferret)?.state ?? 'stopped';
      deps.registry.evict(ferret);
      deps.announce(ferret, state);
      left.push(id);
    }
    return left;
  };
}

/**
 * What the kernel's retention runner drives (CORE-20): the `ferret` kind. The runner passes a CUTOFF (now minus the rule's age),
 * so `due` is ONE indexed query of the lineage and returns the ferrets whose own end time is at or before it: for
 * `archive` the autonomous, stopped, not archived ones; for `delete` the ARCHIVED ones, plus any purge begun and not
 * finished (due whatever the cutoff), without the ones the owner keeps. `archive` takes one ferret through the same verification and commit as the pass did
 * (keeps included), inside the storage's own lanes. `remove` is the purge: inside the ferret's own lane, re-checked,
 * tombstoned, then removed.
 */
export function ferretArchivable(deps: {
  readonly warning: DeleteBrake;
  readonly lineage: { readonly index: LineageIndex; readonly store: Pick<LineageStore, 'due' | 'dueDelete'> };
  readonly archiveOne: (id: string) => Promise<boolean>;
  readonly remove: (id: string) => Promise<RetentionOutcome>;
  /** The archived ferrets the owner keeps, by id. A rejection leaves nothing due. */
  readonly kept: () => Promise<Readonly<Record<string, unknown>>>;
}): Archivable {
  const read = async (...[action, cutoff, limit]: Parameters<Archivable['due']>) =>
    action === 'archive'
      ? await deps.lineage.store.due(epochMs(cutoff), limit)
      : await deps.lineage.store.dueDelete(epochMs(cutoff), limit);
  const candidates = (rows: readonly LineageRow[]): readonly RetentionCandidate[] =>
    rows.flatMap(row =>
      row.endedAtMs === undefined ? [] : [{ id: row.id as string, due: instantFromEpochMs(row.endedAtMs) }],
    );
  const allDue: Archivable['due'] = async (action, cutoff, limit) => {
    const rows = await read(action, cutoff, limit);
    return rows.ok ? candidates(rows.value) : [];
  };
  return {
    kind: 'ferret',
    due: async (action, cutoff, limit) => {
      if (action === 'archive') return await allDue(action, cutoff, limit);
      const kept = await deps.kept();
      // Asked for as many more as are kept, so old kept ones at the front never hide the ones behind them.
      const found = await allDue(action, cutoff, limit + Object.keys(kept).length);
      // A purge already begun is always finished: its files are half gone.
      const goes = (id: string): boolean =>
        !Object.hasOwn(kept, id) || deps.lineage.index.get(id as FerretId)?.purge === 'started';
      return found.filter(({ id }) => goes(id)).slice(0, limit);
    },
    archive: async (id): Promise<RetentionOutcome> => {
      const row = deps.lineage.index.get(id as never);
      if (row === undefined) return { done: false, why: 'gone', sentence: `no ferret ${id}` };
      if (row.archived) return { done: true };
      return (await deps.archiveOne(id))
        ? { done: true }
        : {
            done: false,
            why: 'in_use',
            sentence: `${id} is kept: it is running, pinned, on a task, has an open agenda item or a live helper`,
          };
    },
    remove: deps.remove,
    // The kept ones too: the notice lists them with their Keep pressed. One whose deletion has begun is gone for everybody.
    mayDeleteBySetting: deps.warning(async (action, cutoff, limit) => {
      const rows = await read(action, cutoff, limit);
      // "Nothing is due" ends the warning, so a list that cannot be read must never look like it.
      if (!rows.ok) throw new Error('which ferrets are archived cannot be read');
      return candidates(rows.value).filter(
        ({ id }) => deps.lineage.index.get(id as FerretId)?.purge === undefined,
      );
    }),
  };
}
