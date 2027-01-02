import { type Instant, instantFromEpochMs } from '@ferretry/std';
import type {
  Archivable,
  Log,
  Pacer,
  RetentionAction,
  RetentionCandidate,
  RetentionOutcome,
  RetentionRule,
} from '../../contract/index.ts';
import { ageHours, retentionRule, type RetentionYaml } from '../../contract/index.ts';
import type { RetentionOffer } from '../retention.ts';

/**
 * THE RETENTION RUNNER (CORE-20): one runner for every `Archivable` a plugin offers. It never walks anything: each pass
 * asks every offered kind's own index for what is DUE (`due(action, cutoff, limit)`, by due time) and acts on those
 * ids only, so a pass costs one query per kind and action plus the due items, however much history there is.
 *
 * - ARCHIVE runs by the kind's `archiveAfter` (a duration, or off). DELETE runs only by an explicit `deleteAfter`, or by
 *   `fy purge --yes`; the default is never.
 * - The plugin owns the per-id serial and the safety re-checks (see `Archivable`); the runner only asks and counts.
 * - BOUNDED on every side: a page is {@link RETENTION_PAGE}, a tick takes at most {@link RETENTION_TICK_PAGES} pages per
 *   kind and action, a purge request at most {@link PURGE_MAX_ITEMS} items and {@link PURGE_DEADLINE_MS}, and a Pacer that
 *   says wait ends the pass (the next tick resumes). Work is handed back to the event loop between items.
 * - An item the plugin refuses (`in_use`) is not asked again for {@link DEFER_MS}, so a head of stuck items cannot starve
 *   the ones behind it; the deferred map is bounded and a full one forgets its oldest entry.
 */
const RETENTION_PAGE = 100;
const RETENTION_TICK_PAGES = 5;
export const PURGE_MAX_ITEMS = 500;
const PURGE_DEADLINE_MS = 15_000;
/** How many candidates a dry run lists. */
const PURGE_PREVIEW_MAX = 200;
const DEFER_MS = 60 * 60_000;
const DEFERRED_MAX = 1_000;
const JOB = 'retention';
const aborted = (signal: AbortSignal | undefined): boolean => signal?.aborted ?? false;
/** The kernel job that runs a pass, and how often it ticks. */
export const RETENTION_JOB = 'retention';
export const RETENTION_TICK_MS = 60_000;

/** What a purge (or a tick's delete) did to the items it was handed. */
export interface PurgeReport {
  readonly kind: string;
  readonly deleted: number;
  /** Refused, and why: `in_use` and `not_archived` are the plugin's own sentences. */
  readonly skipped: readonly { readonly id: string; readonly why: string; readonly sentence: string }[];
  readonly gone: number;
  /** More due items remain than this request took (time, size or a Pacer wait stopped it). */
  readonly more: boolean;
}

/** A dry run: what `--yes` would delete, oldest first. */
export interface DueReport {
  readonly kind: string;
  readonly items: readonly RetentionCandidate[];
  /** True when the kind holds more due items than are listed. */
  readonly more: boolean;
}

export interface RetentionRunnerDeps {
  readonly offers: () => readonly RetentionOffer[];
  readonly rules: () => RetentionYaml | undefined;
  readonly nowMs: () => number;
  readonly pacer: Pacer;
  readonly yieldToLoop: () => Promise<void>;
  readonly log: Log;
  /** One line when a pass removed something by the setting, never for an archive (an archive deletes nothing). */
  readonly deletedBySetting?: (report: PurgeReport) => void;
}

export class RetentionRunner {
  private busy = false;
  private readonly deferred = new Map<string, number>();
  /** Kinds whose brake could not answer at the last pass: said once in the log, and again only after it has answered. */
  private readonly brakeFailed = new Set<string>();

  constructor(private readonly deps: RetentionRunnerDeps) {}

  /** Whether one pass or purge is running now (a second never starts beside it). */
  get running(): boolean {
    return this.busy;
  }

  /** The kernel job body, every minute: archive by `archiveAfter`, delete by `deleteAfter`, each only when set. */
  async tick(signal?: AbortSignal): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      for (const offer of this.deps.offers()) {
        if (aborted(signal)) return;
        const { kind } = offer.archivable;
        const rule = retentionRule(this.deps.rules(), kind);
        if (
          rule.archiveAfter !== undefined &&
          !(await this.pass(offer.archivable, 'archive', rule.archiveAfter as number, signal))
        )
          return;
        if ((await this.mayDelete(offer.archivable, rule.deleteAfter)) && rule.deleteAfter !== undefined) {
          const report = await this.removePass(
            offer.archivable,
            rule.deleteAfter as number,
            RETENTION_TICK_PAGES * RETENTION_PAGE,
            signal,
            undefined,
            () => retentionRule(this.deps.rules(), kind).deleteAfter === rule.deleteAfter,
            true,
          );
          if (report.deleted > 0) this.deps.deletedBySetting?.(report);
          if (report.more && report.skipped.length === 0 && report.deleted === 0) return;
        }
      }
    } finally {
      this.busy = false;
    }
  }

  /** Whether the setting may delete this kind on this pass. A kind with a brake is asked, also when the setting is off. */
  private async mayDelete(archivable: Archivable, deleteAfter: RetentionRule['deleteAfter']): Promise<boolean> {
    if (archivable.mayDeleteBySetting === undefined) return deleteAfter !== undefined;
    try {
      const may = await archivable.mayDeleteBySetting(deleteAfter);
      this.brakeFailed.delete(archivable.kind);
      return may;
    } catch (error) {
      if (!this.brakeFailed.has(archivable.kind))
        this.deps.log.warn('nothing is deleted by the setting: what has to be asked first could not answer', {
          kind: archivable.kind,
          error: error instanceof Error ? error.message : String(error),
        });
      this.brakeFailed.add(archivable.kind);
      return false;
    }
  }

  /** What `fy purge` would delete now: the kind's archived items with their own time `olderThanMs` or more ago. */
  async dueForPurge(kind: string | undefined, olderThanMs: number): Promise<readonly DueReport[]> {
    const reports: DueReport[] = [];
    for (const offer of this.select(kind)) {
      const items = await offer.archivable.due('delete', this.cutoff(olderThanMs), PURGE_PREVIEW_MAX + 1);
      reports.push({
        kind: offer.archivable.kind,
        items: items.slice(0, PURGE_PREVIEW_MAX),
        more: items.length > PURGE_PREVIEW_MAX,
      });
    }
    return reports;
  }

  /** `fy purge --yes`: removes what {@link dueForPurge} lists, in the plugin's own order and under its own checks. */
  async purge(kind: string | undefined, olderThanMs: number, signal?: AbortSignal): Promise<readonly PurgeReport[]> {
    if (this.busy) throw new RetentionBusyError();
    this.busy = true;
    try {
      const reports: PurgeReport[] = [];
      const deadline = this.deps.nowMs() + PURGE_DEADLINE_MS;
      for (const offer of this.select(kind))
        reports.push(await this.removePass(offer.archivable, olderThanMs, PURGE_MAX_ITEMS, signal, deadline));
      return reports;
    } finally {
      this.busy = false;
    }
  }

  private select(kind: string | undefined): readonly RetentionOffer[] {
    const offers = this.deps.offers();
    return kind === undefined ? offers : offers.filter(offer => offer.archivable.kind === kind);
  }

  private cutoff(ageMs: number): Instant {
    return instantFromEpochMs(this.deps.nowMs() - ageMs);
  }

  private deferredCount(kind: string): number {
    let count = 0;
    for (const key of this.deferred.keys()) if (key.startsWith(`${kind}:`)) count += 1;
    return count;
  }

  private isDeferred(kind: string, id: string): boolean {
    const until = this.deferred.get(`${kind}:${id}`);
    if (until === undefined) return false;
    if (until <= this.deps.nowMs()) {
      this.deferred.delete(`${kind}:${id}`);
      return false;
    }
    return true;
  }

  private defer(kind: string, id: string): void {
    const key = `${kind}:${id}`;
    this.deferred.delete(key);
    if (this.deferred.size >= DEFERRED_MAX) {
      const oldest = this.deferred.keys().next();
      if (!oldest.done) this.deferred.delete(oldest.value);
    }
    this.deferred.set(key, this.deps.nowMs() + DEFER_MS);
  }

  /** Whether the Pacer lets another slice run; a wait ends the pass, and the next tick resumes it. */
  private paced(): boolean {
    return this.deps.pacer.ask({ job: JOB }).run;
  }

  /** One archive pass for one kind. Answers false when the Pacer said wait (the whole tick stops). */
  private async pass(archivable: Archivable, action: 'archive', ageMs: number, signal?: AbortSignal): Promise<boolean> {
    for (let page = 0; page < RETENTION_TICK_PAGES; page += 1) {
      if (!this.paced()) return false;
      const limit = Math.min(RETENTION_PAGE + this.deferredCount(archivable.kind), DEFERRED_MAX + RETENTION_PAGE);
      const due = await archivable.due(action, this.cutoff(ageMs), limit);
      const fresh = due.filter(candidate => !this.isDeferred(archivable.kind, candidate.id));
      if (fresh.length === 0) return true;
      let acted = 0;
      const refused: string[] = [];
      for (const candidate of fresh.slice(0, RETENTION_PAGE)) {
        if (aborted(signal) || !this.paced()) return false;
        const outcome = await this.act(archivable, action, candidate.id);
        if (outcome.done) acted += 1;
        else refused.push(candidate.id);
        await this.deps.yieldToLoop();
      }
      // Something on this page was archived, so something it waited for may be free now (a lead waits for its helpers,
      // which come after it in time order): each refused one gets ONE more ask before it is deferred for the hour.
      for (const id of acted > 0 ? refused.splice(0) : []) {
        if (aborted(signal) || !this.paced()) return false;
        if ((await this.act(archivable, action, id)).done) acted += 1;
        else refused.push(id);
        await this.deps.yieldToLoop();
      }
      for (const id of refused) this.defer(archivable.kind, id);
      if (acted === 0 || (due.length < limit && fresh.length <= RETENTION_PAGE)) return true;
    }
    return true;
  }

  /** Removes up to `max` due items of one kind and counts what happened. `stands` is asked before each one: a setting changed meanwhile ends it. */
  private async removePass(
    archivable: Archivable,
    ageMs: number,
    max: number,
    signal?: AbortSignal,
    deadlineMs?: number,
    stands: () => boolean = () => true,
    bySetting?: true,
  ): Promise<PurgeReport> {
    const skipped: { id: string; why: string; sentence: string }[] = [];
    let deleted = 0;
    let gone = 0;
    let more = false;
    // Ids this pass was refused: they stay at the head of the plugin's order, so the next page asks for that many more.
    const refused = new Set<string>();
    for (let page = 0; deleted + skipped.length + gone < max; page += 1) {
      if (!this.paced() || aborted(signal)) return { kind: archivable.kind, deleted, skipped, gone, more: true };
      const limit = Math.min(
        RETENTION_PAGE + refused.size + this.deferredCount(archivable.kind),
        DEFERRED_MAX + RETENTION_PAGE,
      );
      const due = await archivable.due('delete', this.cutoff(ageMs), limit);
      const fresh = due.filter(
        candidate => !refused.has(candidate.id) && !this.isDeferred(archivable.kind, candidate.id),
      );
      if (fresh.length === 0) {
        more = false;
        break;
      }
      for (const candidate of fresh.slice(0, RETENTION_PAGE)) {
        if (deleted + skipped.length + gone >= max || aborted(signal) || !this.paced())
          return { kind: archivable.kind, deleted, skipped, gone, more: true };
        if (!stands() || (deadlineMs !== undefined && this.deps.nowMs() >= deadlineMs))
          return { kind: archivable.kind, deleted, skipped, gone, more: true };
        const outcome = await this.act(archivable, 'delete', candidate.id, bySetting);
        if (outcome.done) deleted += 1;
        else if (outcome.why === 'gone') gone += 1;
        else {
          refused.add(candidate.id);
          skipped.push({ id: candidate.id, why: outcome.why, sentence: outcome.sentence });
          this.defer(archivable.kind, candidate.id);
        }
        await this.deps.yieldToLoop();
      }
      more = due.length >= limit || fresh.length > RETENTION_PAGE;
      if (!more) break;
    }
    return { kind: archivable.kind, deleted, skipped, gone, more };
  }

  /** One id, never throwing: a plugin that throws is a refusal with its message, logged once. */
  private async act(
    archivable: Archivable,
    action: RetentionAction,
    id: string,
    bySetting?: true,
  ): Promise<RetentionOutcome> {
    try {
      if (action === 'archive') return await archivable.archive(id);
      return await (bySetting === undefined ? archivable.remove(id) : archivable.remove(id, bySetting));
    } catch (error) {
      const sentence = error instanceof Error ? error.message : String(error);
      this.deps.log.warn('retention could not act on one item', { kind: archivable.kind, action, id, error: sentence });
      return { done: false, why: 'refused', sentence };
    }
  }
}

/** A second purge asked while one runs. */
export class RetentionBusyError extends Error {
  constructor() {
    super('a retention pass or purge is already running; try again in a minute');
    this.name = 'RetentionBusyError';
  }
}

/** The age text a CLI or route carries (`30d`, `72h`, `0`) as milliseconds; `0` is now; `undefined` is not an age. */
export function purgeAgeMs(text: string | undefined): number | undefined {
  if (text === undefined || text === '0') return 0;
  const hours = ageHours(text);
  return hours === undefined ? undefined : hours * 60 * 60_000;
}
