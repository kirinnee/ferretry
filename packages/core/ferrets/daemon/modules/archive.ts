/**
 * THE SESSION ARCHIVE, MOUNTED (U6): finished autonomous ferrets leave the live set, and the people who asked can still
 * read them (docs/session-archive.md). Today's `createSessionArchive` over `DaemonStorage`, run by one kernel job.
 *
 * ON BY DEFAULT (CORE-21): an autonomous ferret that ended 72 hours ago leaves memory; `archive.yaml` `afterHours` changes the
 * age (until CORE-20's `retention.yaml` replaces it) and `off` stops the pass. An archived ferret keeps its row in the lineage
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
 * THE TIMER is no timer of ours: the kernel job ticks every 60 s and a pass runs only when it is DUE: an hour after the
 * last one, or a minute after a pass that left qualifying sessions behind (the per-pass bound), as today. No dynamic timer.
 */
import type { Archivable, Log, RetentionOutcome } from '@ferretry/kernel/contract';
import { epochMs, instantFromEpochMs } from '@ferretry/std';
import { z } from 'zod';
import {
  ArchiveCardStandingsSchema,
  type ArchiveKeepSource,
  type ArchiveSettings,
  type FerretId,
  type FerretState,
} from '../../contract/index.ts';
import { createSessionArchive, type SessionArchive } from '../adapters/session/archive/session-archive.ts';
import type { DaemonStorage } from '../adapters/storage/session-storage.ts';
import type { LineageIndex } from '../lib/registry/lineage-index.ts';
import type { LineageStore } from '../lib/registry/lineage-store.ts';
import type { FerretRegistry } from '../lib/registry/registry.ts';
import type { SessionArchiveSubsystem } from '../lib/runtime/mounts/session-archive.ts';
import { ARCHIVE_PASS_LIMIT_DEFAULT } from '../lib/session/archive/index.ts';
import type { LaneCategory, OpenTaskStanding } from '../lib/session/peers/board.ts';
import type { SessionId } from '../lib/session-id.ts';

/** The kernel job that runs a pass when one is due. */
export const ARCHIVE_PASS_JOB = 'ferrets.archive-pass';
/** How often the job looks at whether a pass is due. */
export const ARCHIVE_TICK_MS = 60_000;
/** The gap after a pass that finished everything that qualified. */
export const ARCHIVE_PASS_EVERY_MS = 60 * 60_000;
/** How long Board or Agenda has to answer one question; an answer that does not come in time keeps the ferret. */
export const ARCHIVE_ANSWER_TIMEOUT_MS = 10_000;
/** How long ONE whole keeps check has, however many ferrets it asks about; past it every ferret asked about is kept. */
export const ARCHIVE_KEEPS_DEADLINE_MS = 10_000;

/** Agenda's answer: a boolean, and nothing that merely reads as one. */
const OpenItemAnswerSchema = z.boolean();

const HOUR_MS = 60 * 60_000;
const LANES: ReadonlySet<string> = new Set<LaneCategory>([
  'backlog',
  'active',
  'review',
  'shipped',
  'verify',
  'closed',
]);

/** How long an autonomous ferret stays in memory after it ended when nothing says otherwise. */
const ARCHIVE_AFTER_HOURS_DEFAULT = 72;

/** The setting as milliseconds: the number named, the default when none is, `undefined` only for `off`. */
export function archiveAfterMs(settings: ArchiveSettings | undefined): number | undefined {
  const hours = settings?.afterHours;
  if (hours === 'off') return undefined;
  return (typeof hours === 'number' ? hours : ARCHIVE_AFTER_HOURS_DEFAULT) * HOUR_MS;
}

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

export interface ArchiveDeps {
  readonly storage: DaemonStorage;
  /** The lineage index: who is due by end time and who has live helpers, from memory and one indexed query. */
  readonly lineage: { readonly index: LineageIndex; readonly store: Pick<LineageStore, 'due'> };
  /** Ferrets that left the live set: their records leave memory and `FerretChanged` `archived` is announced. */
  readonly archived: (ids: readonly string[]) => Promise<readonly string[]>;
  /** The one setting (`kernel.config.file(ArchiveConfigFile)`), read at each tick. */
  readonly settings: () => ArchiveSettings | undefined;
  readonly nowMs: () => number;
  /** The ferrets the owner pinned. */
  readonly pinned: () => Promise<ReadonlyMap<string, string>>;
  /** What Board and Agenda contributed (`ArchiveKeeps`), asked afresh each time: a plugin may stop. */
  readonly keeps: () => readonly ArchiveKeepSource[];
  /** Whether the daemon still holds this ferret as running. */
  readonly isLive: (ferret: string) => boolean;
  /** Settles when the store's archive registry is loaded; a pass never runs before it. */
  readonly loaded: () => Promise<unknown>;
  readonly yieldToLoop: () => Promise<void>;
  readonly directory: (id: SessionId) => string;
  /** Runs `fire` once after `delayMs` (the kernel clock), and answers how to cancel it: the bound on each answer. */
  readonly after: (delayMs: number, fire: () => void) => () => void;
  readonly log: Log;
  /** The most ferrets one pass archives; default {@link ARCHIVE_PASS_LIMIT_DEFAULT}. */
  readonly passLimit?: number;
}

export interface MountedArchive {
  /** The routes' view: count and list always, and `run` only while a pass may run. */
  readonly subsystem: SessionArchiveSubsystem;
  /** The `ferret` kind the kernel's retention runner drives (CORE-20): due from the lineage index, archive one by id. */
  readonly archivable: Archivable;
  /** What the kernel job calls every {@link ARCHIVE_TICK_MS}: runs a pass only when one is due; `signal` stops it. */
  tick(signal?: AbortSignal): Promise<void>;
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
  let running: { readonly afterMs: number; readonly archive: SessionArchive } | undefined;
  // A pass is due at once the first time, then by what the last one left behind.
  let dueAtMs = 0;

  const archiving = (afterMs: number): SessionArchive => {
    if (running?.afterMs !== afterMs) running = { afterMs, archive: build(afterMs) };
    return running.archive;
  };
  /** Whether Board AND Agenda have both answered for their half: the only condition a pass may run under. */
  const answered = (): boolean => boards().length > 0 && agendas().length > 0;

  const archivable = ferretArchivable({
    lineage: deps.lineage,
    afterMs: () => archiveAfterMs(deps.settings()),
    archiveOne: async id => {
      const afterMs = archiveAfterMs(deps.settings());
      if (afterMs === undefined || !answered()) return false;
      await deps.loaded();
      return (await archiving(afterMs).archiveOne?.(id)) === true;
    },
  });
  return {
    subsystem: reading,
    archivable,
    tick: async signal => {
      if (signal?.aborted === true) return;
      const afterMs = archiveAfterMs(deps.settings());
      if (afterMs === undefined) return;
      if (deps.nowMs() < dueAtMs) return;
      if (!answered()) {
        deps.log.debug('the archive pass waits: Board and Agenda have not both said what keeps a ferret live');
        return;
      }
      const run = archiving(afterMs).subsystem.run;
      if (run === undefined) return;
      try {
        // A store whose archive could not be loaded fails the pass like any other failure: tried again an hour later.
        await deps.loaded();
        const result = await run(signal);
        // Another pass is still running: its own end decides the next one.
        if (result === undefined) return;
        dueAtMs = deps.nowMs() + (result.deferred > 0 ? ARCHIVE_TICK_MS : ARCHIVE_PASS_EVERY_MS);
        if (result.archived > 0)
          deps.log.info('finished ferrets left the live set', { archived: result.archived, deferred: result.deferred });
      } catch (error) {
        // A failed pass tries again at the next hour, never in a loop; every session it did not finish stays live.
        dueAtMs = deps.nowMs() + ARCHIVE_PASS_EVERY_MS;
        deps.log.warn('the archive pass failed; every ferret stays live until the next one', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
  };
}

/**
 * Ferrets that left the live set leave memory, in the order the security of it needs: the row that says "archived" is
 * COMMITTED to the lineage database FIRST (`flush` answers whether everything pending is committed); only then is the record
 * evicted and the change announced. A crash in between leaves the ferret live (the next boot reads it), never evicted and
 * unmarked; an index that cannot commit evicts nothing and says so once. Answers the ferrets that really left memory.
 */
export function evictArchived(deps: {
  readonly registry: Pick<FerretRegistry, 'lineage' | 'evict' | 'get'>;
  readonly flush: () => Promise<boolean>;
  /** Whether the session store's own archive still says this ferret is archived. */
  readonly sessionArchived: (ferret: string) => boolean;
  /** Takes a ferret back out of the session store's archive (what a write does), so both halves agree. */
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
    const marked = ids.filter(id => deps.registry.lineage.setArchived(id as FerretId, true));
    if (marked.length === 0) return [];
    if (!(await deps.flush())) {
      for (const id of marked) deps.registry.lineage.setArchived(id as FerretId, false);
      deps.log.warn('the lineage index could not commit the archive, so no ferret was evicted from memory this time');
      return [];
    }
    // The commit took time: a resume or prompt may have put the record back meanwhile (that resets the row to not archived
    // and holds it running). Every id is checked AGAIN, right before it leaves; one that is no longer a stopped, archived
    // ferret in BOTH halves is un-marked and kept, and the session store is told so its archive agrees.
    const left: string[] = [];
    for (const id of marked) {
      const ferret = id as FerretId;
      const held = deps.registry.get(ferret);
      const still =
        deps.registry.lineage.isArchived(ferret) &&
        (held === undefined || held.state === 'stopped') &&
        deps.sessionArchived(id);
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
 * What the kernel's retention runner drives (CORE-20): the `ferret` kind. `due` is ONE indexed query of the lineage
 * (autonomous, stopped, not archived, oldest end first, never a walk); `archive` takes one ferret through the same
 * verification and commit as a pass (keeps included), inside the storage's own lanes. A ferret cannot be removed yet: the
 * purge belongs to CORE-20, so `remove` refuses and says so.
 */
export function ferretArchivable(deps: {
  readonly lineage: { readonly index: LineageIndex; readonly store: Pick<LineageStore, 'due'> };
  readonly afterMs: () => number | undefined;
  readonly archiveOne: (id: string) => Promise<boolean>;
}): Archivable {
  return {
    kind: 'ferret',
    due: async (action, now, limit) => {
      const afterMs = deps.afterMs();
      if (action !== 'archive' || afterMs === undefined) return [];
      const rows = await deps.lineage.store.due(epochMs(now) - afterMs, limit);
      if (!rows.ok) return [];
      return rows.value.flatMap(row =>
        row.endedAtMs === undefined ? [] : [{ id: row.id as string, due: instantFromEpochMs(row.endedAtMs + afterMs) }],
      );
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
    remove: async id => ({
      done: false,
      why: 'refused',
      sentence: `ferret ${id} is not removed here: deleting a ferret is the purge (CORE-20), which is not built yet`,
    }),
  };
}
