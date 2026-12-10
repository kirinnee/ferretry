import { ARCHIVE_AFTER_MS_DEFAULT, ARCHIVE_PASS_LIMIT_DEFAULT, type ArchiveSession, decideArchive } from './policy.ts';

/** What one pass did. */
export interface ArchivePassResult {
  /** Sessions that left the live set this pass. */
  readonly archived: number;
  /** Sessions that qualify but wait for the next pass (the per-pass bound). */
  readonly deferred: number;
  /** Sessions the pass looked at (the due ones and their live descendants): never the whole fleet. */
  readonly live: number;
}

/** A position in the due order, handed back to `sessions` to read the next page. */
export interface ArchiveCursor {
  readonly endedAtMs: number;
  readonly id: string;
}

/** One page of the due ferrets and what the rule needs besides them: their live descendants (a lead leaves after its helpers). */
export interface ArchivePage {
  readonly roster: readonly ArchiveSession[];
  /** Where the next page starts; `undefined` when the due order is exhausted. */
  readonly next: ArchiveCursor | undefined;
}

export interface SessionArchivePorts {
  readonly clock: { nowMs(): number };
  /**
   * The next page of ferrets due by end time (autonomous, ended, not archived, ended at least the age ago), oldest end
   * first, read from the lineage index in ONE indexed query, plus every live descendant of those, from memory. The cost of
   * a page is its size, never the fleet's. A ferret the index cannot describe is simply absent (kept).
   */
  sessions(after: ArchiveCursor | undefined, limit: number): Promise<ArchivePage>;
  /**
   * Which of these sessions something outside them keeps live (a pin, a card in flight, an open agenda item), with
   * why. Asked only about sessions that already qualify by age and kind, so the reads it costs are the few that
   * matter. A session it cannot answer for is named as kept.
   */
  kept(ids: readonly string[], signal?: AbortSignal): Promise<ReadonlyMap<string, string>>;
  /**
   * Takes these sessions out of the live set. Answers how many left. `roster` is what the decision was made from: the
   * adapter checks the lineage and the keep signals AGAIN at the commit boundary, with the sessions' lanes held,
   * because the roster is only a snapshot.
   */
  archive(ids: readonly string[], roster: readonly ArchiveSession[], signal?: AbortSignal): Promise<number>;
}

export interface SessionArchiveSettings {
  readonly afterMs: number;
  readonly passLimit: number;
}

const SESSION_ARCHIVE_SETTINGS_DEFAULT: SessionArchiveSettings = {
  afterMs: ARCHIVE_AFTER_MS_DEFAULT,
  passLimit: ARCHIVE_PASS_LIMIT_DEFAULT,
};

/** The most pages one pass reads, so a pass over ferrets that are all kept (a pin, a card) still ends. */
export const ARCHIVE_PASS_PAGES = 5;

/** Read afresh each time: an abort can land while a keep question is in flight, which narrowing would not see. */
const stoppedNow = (signal: AbortSignal | undefined): boolean => signal?.aborted === true;

/**
 * Takes finished autonomous sessions out of the live set (docs/session-archive.md).
 *
 * PICKED, NEVER WALKED. A pass reads the due ferrets from the lineage index by end time, one page at a time, and decides
 * over that page and its live descendants. A page whose ferrets are all kept (pinned, on a task) is passed over by moving
 * the cursor, which the service keeps between passes, so a kept ferret never starves the ones behind it; the cursor
 * starts again from the oldest once the order is exhausted. At most {@link ARCHIVE_PASS_PAGES} pages per pass: the cost
 * is the due items, however long the history.
 *
 * TWO LOOKS per page. The first applies the rule with nothing kept (a pure computation over what the page holds); only
 * the ferrets that qualify are asked about their keep signals, and the rule is applied again with the answers.
 *
 * ONE PASS AT A TIME. A pass that is still running makes the next request a no-op rather than a second one.
 */
export class SessionArchiveService {
  private running = false;
  private cursor: ArchiveCursor | undefined;

  constructor(
    private readonly ports: SessionArchivePorts,
    private readonly settings: SessionArchiveSettings = SESSION_ARCHIVE_SETTINGS_DEFAULT,
  ) {}

  /** One pass; `undefined` when one is already running. */
  async runPass(signal?: AbortSignal): Promise<ArchivePassResult | undefined> {
    if (this.running) return undefined;
    this.running = true;
    try {
      let archived = 0;
      let deferred = 0;
      let looked = 0;
      for (let pages = 0; pages < ARCHIVE_PASS_PAGES && archived < this.settings.passLimit; pages += 1) {
        if (signal?.aborted === true) break;
        const page = await this.ports.sessions(this.cursor, this.settings.passLimit);
        looked += page.roster.length;
        const base = { nowMs: this.ports.clock.nowMs(), afterMs: this.settings.afterMs };
        const qualifying = decideArchive(page.roster, {
          ...base,
          kept: new Map(),
          limit: Number.POSITIVE_INFINITY,
        }).archive;
        this.cursor = page.next;
        if (qualifying.length > 0) {
          const kept = await this.ports.kept(qualifying, signal);
          // A stopped pass archives nothing: whatever the keeps answered after the stop is not to be acted on.
          if (stoppedNow(signal)) break;
          const decision = decideArchive(page.roster, {
            ...base,
            kept,
            limit: this.settings.passLimit - archived,
          });
          deferred += decision.deferred;
          if (decision.archive.length > 0) archived += await this.ports.archive(decision.archive, page.roster, signal);
        }
        if (page.next === undefined) break;
      }
      // The due order was not exhausted (the limit or the page bound ended the pass): there is more for the next pass.
      if (this.cursor !== undefined && deferred === 0) deferred = 1;
      return { archived, deferred, live: looked };
    } finally {
      this.running = false;
    }
  }
}
