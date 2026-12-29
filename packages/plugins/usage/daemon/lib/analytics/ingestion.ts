import type { AnalyticsIndexStatus, AnalyticsModelAliasGroup, AnalyticsRawSession } from '../../../contract/index.ts';
import { type AnalyticsIngestRefusal, gateAnalyticsIngest } from './ingest.ts';
import { withCostEvidence } from './cost-evidence.ts';
import { highestCostOf } from './highest-cost.ts';
import { type AnalyticsPricingRate, analyticsCatalogAliasGroups, listClosesGap } from './pricing.ts';
import { deriveAnalyticsSessionRecord, type FinishedAnalyticsSession } from './session-record.ts';
import {
  type AnalyticsIndexStore,
  type AnalyticsIngestedMarker,
  type AnalyticsStoredSession,
  analyticsIngestSignature,
  analyticsPricingCatalogFingerprint,
  floorSignature,
  isCurrentRulesSignature,
  sameSignature,
} from './store.ts';
import { type AnalyticsTranscriptFold, foldAnalyticsTurns } from './turn-fold.ts';

/** Whether a stored row holds figures counted by the OLD rules: a proven total whose signature is not of the current rules. */
const countedTheOldWay = (marker: AnalyticsIngestedMarker | undefined): boolean =>
  marker !== undefined && marker.hasUsage && !isCurrentRulesSignature(marker.signature);

/** Whether an archived row owes nothing: a proven total of the current rules that no missing price keeps short. */
const isSettled = (marker: AnalyticsIngestedMarker | undefined): boolean =>
  marker?.hasUsage === true && !countedTheOldWay(marker) && marker.noPrice === undefined;

/**
 * Whether a stored row has figures that a refused read could take away. One of 0 tokens and no dollars has none: a session of error
 * answers only (a login that failed), which the old rules stored as a count of 0 and the current ones store as "no usage".
 */
const holdsFigures = (marker: AnalyticsIngestedMarker | undefined): boolean =>
  marker?.hasUsage === true && (marker.tokens !== 0 || (marker.dollars ?? 0) > 0);

/** Wakes the ingestion loop: a pass follows in `delayMs`. The kernel's job runner is the only timer. */
interface IngestTrigger {
  nudge(delayMs: number): void;
  /** Runs `fire` once after `delayMs`: lets go of what was held for questions that come together. */
  after?(delayMs: number, fire: () => void): void;
}

/**
 * One session as its durable documents describe it, BEFORE anything has judged whether it ended.
 *
 * The terminality fields are optional-shaped on purpose: deciding them is the gate's job, and a
 * candidate source that pre-filtered them would be a second, unstated copy of that decision.
 */
export type AnalyticsIngestCandidate = Omit<
  FinishedAnalyticsSession,
  'createdAt' | 'finishedAt' | 'status' | 'stalled' | 'failed' | 'completed' | 'usage'
> & {
  readonly createdAt?: string | null;
  readonly finishedAt?: string | null;
  readonly status?: string | null;
};

/** Every session the daemon holds durable documents for, parsed but unjudged. */
/** A session's transcript, read and folded off the event loop: the fold alone comes back. */
interface AnalyticsTranscriptFoldSource {
  /** `catalog` is the price list the pass signs its rows with: dollars the fold states must be made with that very list. */
  foldFor(
    sessionId: string,
    aliasGroups: readonly AnalyticsModelAliasGroup[],
    catalog: readonly AnalyticsPricingRate[],
  ): Promise<AnalyticsTranscriptFold>;
}

/** What a stopped session's own documents add to its summary: read for a session that is DUE, never for the whole fleet. */
type AnalyticsIngestEvidence = Pick<
  AnalyticsIngestCandidate,
  'selectedModel' | 'turns' | 'startedAt' | 'contextWindow' | 'contextEndPercent'
>;

interface AnalyticsIngestCandidateSource {
  /** Every session's summary: cheap (the registry holds them) and unread of any document, so listing costs no disk. */
  listCandidates(): Promise<readonly AnalyticsIngestCandidate[]>;
  /**
   * One session's own documents, read when a pass is about to ingest it. They are NOT part of the signature: a
   * stopped session's documents are final, and a revive that stops again moves `finishedAt`, which is. `undefined`
   * is an unreadable document: the row is written from the summary alone.
   */
  evidence?(sessionId: string): Promise<AnalyticsIngestEvidence | undefined>;
  /**
   * The sessions the archive has taken out of the live list (docs/session-archive.md). They are finished, so the rows
   * ingested when they ended STAY — a session that merely left the list is not a session whose documents are gone —
   * and only one that was never ingested (a store that was rebuilt since) is read, through {@link candidate}, newest first and
   * at most {@link ARCHIVED_READS_PER_PASS} a pass.
   *
   * `undefined` is "not known yet" (the index that says who is archived is still loading, or could not be read), never an empty
   * archive: a pass that cannot tell an archived session from a purged one deletes NOTHING. Read AFTER {@link listCandidates}, so a
   * session archived between the two reads is in at least one of them.
   */
  archived?(): readonly string[] | undefined;
  /** One session's candidate, read on demand: how a never-ingested archived session is brought in. */
  candidate?(sessionId: string): Promise<AnalyticsIngestCandidate | undefined>;
  /**
   * Of these stored sessions — the ones a pass is about to forget because the live list and the archive both lack them — the
   * ones whose folder is REALLY gone (purged, or never held). A session that is not in the answer keeps its row: a record that
   * could not be loaded at boot is in neither list while its folder is still there. `undefined` is no answer, and keeps them all.
   * Absent means the source has no such notion, and a session in neither list goes as it always did. A session the live list
   * names but that is not an ended one (a revive, running again) is never asked about: its row goes as before.
   */
  gone?(sessionIds: readonly string[]): Promise<readonly string[] | undefined>;
}

interface AnalyticsIngestClock {
  now(): string;
}

export interface AnalyticsIngestionParts {
  readonly candidates: AnalyticsIngestCandidateSource;
  /** Reads a ferret's turns through its harness and folds them: the fold alone comes back. A fold that RAISES is a source error. */
  readonly folds: AnalyticsTranscriptFoldSource;
  readonly store: AnalyticsIndexStore;
  /**
   * The rate catalog, read once at the start of every pass and held for that pass only, so an operator
   * editing prices while the daemon runs is reflected by the next pass — never a restart.
   *
   * ASYNC ON PURPOSE. The composition root's real provider reads a config document that may not be in
   * memory, and a synchronous callback could not represent that read; making the seam async here is what
   * lets the daemon price from a live catalog without the ingestion service knowing how it is stored.
   *
   * A provider that REJECTS refuses the whole pass. With no catalog, no row could be priced, and
   * substituting an empty one would silently store a fleet's worth of unpriced rows — so the rejection
   * propagates out of the pass rather than being caught and counted the way a single transcript read is.
   */
  readonly pricing: () => Promise<readonly AnalyticsPricingRate[]>;
  /**
   * Why a model has no list price, by model identity (its maker's own sentence), read with the catalog. A read that fails is an
   * empty answer: the gap then says only that no price is listed, as it did before. Absent: no reasons.
   */
  readonly noPriceReasons?: () => Promise<ReadonlyMap<string, string>>;
  readonly clock: AnalyticsIngestClock;
  /** How many transcripts may be folded at once. Each read is bounded on its own; this bounds how
   *  many of those bounds are resident at the same instant. */
  readonly concurrency: number;
  /**
   * How many transcripts one pass may read at most; the rest are left for the next pass.
   *
   * A rebuild over a large fleet used to read every finished transcript in one pass — hundreds of
   * megabytes, all at once, every boot. A cap turns that into a few each minute, so ingestion catches up
   * steadily instead of in one burst that holds everything else back. Absent is no cap.
   */
  readonly readsPerPass?: number;
  /**
   * Whether the store handed over was created fresh or discarded on open, so nothing carried across.
   *
   * DECLARED rather than inferred from an empty table. A daemon whose index was thrown away — a schema
   * it did not recognise, a file naming another state home — owes a full rebuild, and a daemon that
   * has simply never finished a session owes nothing. Both look like zero rows.
   */
  readonly rebuildRequired: boolean;
  /**
   * When a pass is due (docs/design/housekeeping-worker.md §4 PR 4): nudged by the events that change
   * what a pass would write, with a slow backstop of its own. Absent, nothing is ever due on its own —
   * passes run only when asked for.
   */
  readonly trigger?: IngestTrigger;
}

/**
 * How long after a session ends its pass runs: long enough for the harness's last transcript lines to
 * land, so the one read of a finished transcript is of the finished one. The sweep this replaced ran
 * once a minute, so a session waited thirty seconds on average for it anyway.
 */
export const ANALYTICS_ENDED_SETTLE_MS = 30_000;

/** How long after the rates may have moved — a pricing edit, a config or catalog change — a pass runs. */
export const ANALYTICS_PRICING_SETTLE_MS = 5_000;

/**
 * How many archived sessions one pass may bring back (read once each, newest first). A machine with 10,000 archived ferrets and a
 * rebuilt store catches up at this many a pass, one pass a {@link ANALYTICS_CATCH_UP_MS}: 48 a minute is about 3.5 hours for the
 * 10,000. Ids already stored cost a set lookup, never a read.
 */
export const ARCHIVED_READS_PER_PASS = 48;

/** How many reads of an archived session may come back without a proven row before it is asked only once a day. */
const ARCHIVED_MISSES_BEFORE_QUIET = 3;

/** How long an archived session that missed {@link ARCHIVED_MISSES_BEFORE_QUIET} times in a row waits before it is asked again. */
const ARCHIVED_QUIET_MS = 24 * 60 * 60_000;

/** How soon a pass that stopped at its read cap is followed by the next, to keep catching up. */
export const ANALYTICS_CATCH_UP_MS = 60_000;

/**
 * The backstop: a pass at least this often, whatever happened. It is what retries a refusal — which
 * stands for exactly this long ({@link REFUSAL_RETRY_MS}) — and what notices a session whose documents
 * were removed, or a pricing document edited behind the daemon's back: inputs with no event to hear.
 */
export const ANALYTICS_BACKSTOP_MS = 15 * 60_000;

/**
 * The ingestion loop as the daemon process arms it.
 *
 * A background pass with no route would be invisible to the reachability gate, which is how a
 * subsystem ships unmounted — so this is a mounted subsystem in its own right rather than a timer the
 * read surface happens to own.
 */
interface AnalyticsIngestionLoop {
  /** Whether the first pass must be a rebuild rather than an incremental one. */
  readonly rebuildRequired: boolean;
  ingest(): Promise<AnalyticsIngestSummary>;
  rebuild(): Promise<AnalyticsIngestSummary>;
}

/** What one ingestion pass did. Every number is a count of sessions. */
export interface AnalyticsIngestSummary {
  /** Durable session documents examined. */
  readonly examined: number;
  /** Sessions the terminal-state gate refused, with the reasons it gave. */
  readonly gateRefused: number;
  readonly gateRefusals: Readonly<Partial<Record<AnalyticsIngestRefusal, number>>>;
  /** Rows written or replaced. */
  readonly ingested: number;
  /** Sessions already stored whose evidence cannot have changed, so no transcript was read. */
  readonly unchanged: number;
  /**
   * Sessions whose last read was REFUSED and whose evidence has not changed since, left unread this
   * pass because that refusal is younger than {@link REFUSAL_RETRY_MS}. Their stored rows keep saying
   * exactly what they said — refused, never zero.
   */
  readonly deferred: number;
  /** Sessions due a read that this pass left for the next one, because it reached its read cap. */
  readonly postponed: number;
  /** Rows stored with a token total this daemon could not prove. Never stored as zero. */
  readonly usageRefused: number;
  /** Stored rows WITH figures whose re-read was refused this pass: each stays exactly as it was (and is not read again for a while). */
  readonly keptProven: number;
  /** Transcript reads that raised rather than answering. */
  readonly sourceErrors: number;
  /** Rows dropped because the daemon no longer holds a durable record for that session. */
  readonly forgotten: number;
  readonly completedAt: string;
}

/** The analytics index as a reader sees it: the rows, and what they consist of. */
export interface AnalyticsIndexRead {
  readonly rows: readonly AnalyticsRawSession[];
  readonly status: AnalyticsIndexStatus;
  /** When this read was taken, by the ingestion clock: the instant a relative range ends at. */
  readonly now: string;
}

const countOld = (markers: ReadonlyMap<string, AnalyticsIngestedMarker>): number =>
  [...markers.values()].filter(countedTheOldWay).length;

interface AdmittedCandidate {
  readonly candidate: AnalyticsIngestCandidate;
  readonly session: Omit<FinishedAnalyticsSession, 'usage'>;
  readonly signature: string;
}

/**
 * Ingestion of finished sessions into the queryable analytics store, and the read over it.
 *
 * WHY A STORE AT ALL. The analytics read used to derive everything per request: every finished
 * session's documents parsed and its whole transcript folded, on every question. That made the cost of
 * one query grow with the entire history of the fleet, and it meant no richer analytics surface could
 * be built on top without paying that cost per panel. Ingesting once at a terminal state and querying
 * the result is the foundation the rest of analytics needs.
 *
 * WHAT IS INGESTED, AND WHEN. Only a session in a durable terminal state — see `gateAnalyticsIngest`.
 * A session still running is not ingested at all, rather than ingested with the totals it happens to
 * have; a session whose transcript this daemon could not read IS ingested, as a row whose token
 * columns are null and whose refusal reason is recorded. Neither is ever stored as a zero.
 *
 * WHY RE-INGESTION IS SAFE. Rows are keyed on the session id and no column accumulates, so a pass that
 * runs twice replaces rather than adds. A crash mid-pass leaves the rows it had already written, and
 * the next pass reproduces exactly the same rows for the same evidence.
 *
 * WHY REFUSALS ARE RE-ATTEMPTED. A signature match skips the transcript read only for a row that
 * already carries a proven total. A refusal says what this daemon could read at that moment — a
 * transcript it had not yet resolved, a file mid-write — so it is retried, and the row is corrected as
 * soon as the evidence can be read. A proven total is never re-read: the session is over and its
 * transcript is final.
 */
/**
 * How long a refused read stands before a pass reads that transcript again, while nothing about the
 * session has changed.
 *
 * A refusal used to be retried on EVERY pass, and the commonest refusal is permanent: a finished
 * transcript bigger than the bounded read is refused as truncated, and stays exactly that big. Each
 * retry re-read 32 MiB from byte zero and parsed it — most of a second of a blocked event loop per
 * session, every minute, for as long as the daemon ran. A refusal that a changed session could clear
 * is still re-read at once, because its signature moves; only an identical one waits.
 */
export const REFUSAL_RETRY_MS = 15 * 60_000;
/** A floor made at a last line that was not whole is read again after this long, this many times: the line may arrive a moment later. */
const FLOOR_RETRY_MS = 15 * 60_000;
const FLOOR_RETRIES = 3;

/**
 * The refusals that waited on a read of the transcript itself — the expensive ones, and the ones a
 * finished session's final transcript will give again. "Unresolved" and "unreadable" are NOT here:
 * neither read the file, and either can clear the moment a transcript is attributed or a disk comes
 * back, so they are retried on every pass as before.
 */
const READ_REFUSALS: ReadonlySet<string> = new Set([
  'transcript_damaged',
  'transcript_incomplete',
  'no_usage_evidence',
  'ambiguous_token_accounting',
]);

/**
 * How long the finished rows of one read are handed to the questions that follow it. An Insights page over a full month asks once per
 * day, all together, and each question used to price every row anew: seconds of a daemon standing still. Short, because a row's cost
 * at today's prices depends on the clock.
 */
export const SHARED_ROWS_MS = 5_000;

/** Marks of kept rows, each with the model it says (or none). It says when it really changed: the marks are part of the finished rows. */
class Marks extends Map<string, string | undefined> {
  constructor(private readonly changed: () => void) {
    super();
  }
  override set(id: string, model?: string): this {
    if (!this.has(id) || this.get(id) !== model) this.changed();
    return super.set(id, model);
  }
  override delete(id: string): boolean {
    const held = super.delete(id);
    if (held) this.changed();
    return held;
  }
}

export class AnalyticsIngestionService implements AnalyticsIngestionLoop {
  /** The finished rows of the last read, for the questions that come with it: see {@link SHARED_ROWS_MS}. Nobody may change them. */
  private finished:
    | { readonly rows: readonly AnalyticsRawSession[]; readonly atMs: number; readonly made: number }
    | undefined;
  /** How many times the finished rows were made: what a waiting timer remembers of them. */
  private timesMade = 0;
  /** Something the finished rows are made of moved (also in the middle of a pass): the next read makes them anew. */
  private readonly outdated = (): void => {
    this.finished = undefined;
  };
  private pass: AnalyticsIngestSummary | undefined;
  /** How many stored rows are counted the old way; `undefined` until the first pass or read counts them. */
  private notCounted: number | undefined;
  /**
   * The sessions whose stored figures were kept the last time they were read again, because the read was refused (their conversation
   * is gone or cannot be read now) or a price is missing. Where a missing price ALONE keeps them, the mark says the model.
   * Memory only: a daemon that restarts finds them again on its first pass.
   */
  private readonly keptOld = new Marks(this.outdated);
  /** Kept rows whose session ended LATER than the stored row says: what it spent after is not in it, so it says "at least". */
  private readonly keptMoved = new Marks(this.outdated);
  /**
   * An ingest pass asked for and not yet started. A second ask while one is waiting joins it instead
   * of queueing another: the waiting pass will read everything the second would have, and a timer that
   * outpaced a slow pass used to grow this queue without bound.
   */
  private waiting: Promise<AnalyticsIngestSummary> | undefined;
  /** When each session's read was last refused, and under which signature. See {@link REFUSAL_RETRY_MS}. */
  private readonly refusals = new Map<
    string,
    { readonly signature: string; readonly atMs: number; readonly settled?: true }
  >();
  /** Floors made at a record that was not whole: how often each was read, and when last. */
  private readonly pausedFloors = new Map<string, { readonly count: number; readonly atMs: number }>();
  /**
   * When an archived session was last read without a proven row to show for it: see {@link archivedCandidates}. `list`: only a price
   * is missing, so it is no failure: the price list it was looked at with.
   */
  private readonly archivedMisses = new Map<
    string,
    { readonly atMs: number; readonly count: number; readonly list?: string }
  >();
  /** The price list the last pass read, by its fingerprint; `undefined` before a pass and while one is reading it. */
  private pricedWith: string | undefined;
  /** A pass is asked for because a price was written, and has not begun. */
  private priceWait = false;
  /**
   * Passes asked for and not yet finished, including any still queued.
   *
   * COUNTED rather than flagged, because a pass that completes while another is queued behind it has not
   * left the index settled. A boolean set by the finisher would report `refreshing: false` with work
   * still outstanding, which is the reading a caller uses to decide the index is as complete as it gets.
   */
  private pending = 0;
  /** The tail of the pass chain. Always settled, never rejected. */
  private chain: Promise<void> = Promise.resolve();
  /** The sessions the last pass admitted: every one the index holds a row for, or is about to. */
  private admitted: ReadonlySet<string> = new Set();
  /** The catalog the last pass priced with: what "today's rates" means to a read between passes. */
  private catalog: readonly AnalyticsPricingRate[] | undefined;
  /** The reasons models have no list price, read with that catalog. */
  private noPrice: ReadonlyMap<string, string> | undefined;

  constructor(private readonly parts: AnalyticsIngestionParts) {}

  /** Storage wrote this session's state: a pass follows when the write {@link owes} one. */
  ferretChanged(sessionId: string, stopped: boolean): void {
    if (this.owes(sessionId, stopped)) this.parts.trigger?.nudge(ANALYTICS_ENDED_SETTLE_MS);
  }

  /**
   * A price was written. Every row's signature carries the catalog's fingerprint, so a pass re-prices exactly the rows a real
   * change touched. A list that says what the last pass priced with asks for nothing, and edits that come together share one pass.
   */
  async pricingChanged(): Promise<void> {
    // Read after the write, by each edit for itself. A list that cannot be read now is the pass's to report: it is asked for all the same.
    const list = await this.parts.pricing().then(analyticsPricingCatalogFingerprint, () => undefined);
    if (this.priceWait || (list !== undefined && list === this.pricedWith)) return;
    this.priceWait = true;
    this.parts.trigger?.nudge(ANALYTICS_PRICING_SETTLE_MS);
  }

  /**
   * Whether a state document just written for `sessionId` could change what the index holds, so a pass
   * is owed for it.
   *
   * A session that has ENDED is owed one: it may be new to the index, or its row's evidence may have
   * moved. A session that has not ended is owed one only when the index holds it — a revive, whose
   * row the next pass must drop. Every other write — a running session's turn, its usage, its
   * attention — changes nothing a pass would write, which is what lets ingestion wait for an event
   * instead of sweeping every minute.
   */
  owes(sessionId: string, stopped: boolean): boolean {
    return stopped || this.admitted.has(sessionId);
  }

  get rebuildRequired(): boolean {
    return this.parts.rebuildRequired;
  }

  /**
   * Whether nothing is due: a pass has run, none is asked for, and the last one left no session unread for its cap. What
   * work that may wait for (the commands' backfill) asks, so it never competes with the ingestion it follows.
   */
  get idle(): boolean {
    return this.pass !== undefined && this.pending === 0 && this.pass.postponed === 0;
  }

  /** Discard the whole materialization and rebuild it from the durable records. */
  async rebuild(): Promise<AnalyticsIngestSummary> {
    return await this.enqueue(async () => {
      this.parts.store.drop();
      this.outdated();
      return await this.sweep();
    });
  }

  /** One pass over every session the daemon holds durable documents for. */
  async ingest(): Promise<AnalyticsIngestSummary> {
    if (this.waiting !== undefined) return await this.waiting;
    const pass = this.enqueue(async () => {
      this.waiting = undefined;
      return await this.sweep();
    });
    this.waiting = pass;
    return await pass;
  }

  /**
   * Passes run one at a time, in the order they were asked for.
   *
   * Two overlapping passes would each read the store's markers before the other wrote its rows, so the
   * loser would re-fold transcripts the winner had just proved — and a rebuild interleaved with a pass
   * would drop rows that pass was about to count as unchanged. The timer keeps firing regardless of how
   * long a pass takes, which is exactly the case this serializes.
   */
  private async enqueue(work: () => Promise<AnalyticsIngestSummary>): Promise<AnalyticsIngestSummary> {
    // Counted the moment the pass is ASKED FOR, not when it starts running: between those two instants
    // there is outstanding work, and a read that called the index settled would be wrong.
    this.pending += 1;
    const next = this.chain.then(async () => {
      try {
        const summary = await work();
        this.pass = summary;
        return summary;
      } finally {
        this.pending -= 1;
      }
    });
    this.chain = next.then(
      () => undefined,
      () => undefined,
    );
    return await next;
  }

  /**
   * What one session cost, as it was priced when ingested: one KEYED read of that session's row. `undefined` when the
   * session has no row yet or its tokens could not be priced; a caller that asks again later (the Warden does, for a day)
   * gets the price once the pass has ingested the transcript.
   */
  costUsdMicrosOf(sessionId: string): number | undefined {
    return this.parts.store.row(sessionId)?.raw.equivalentApiCostUsdMicros ?? undefined;
  }

  /**
   * The stored rows as they were priced when ingested: one read of the store, and no re-pricing at today's rates (which
   * {@link read} does for every row). For a caller that sums what the rows already say.
   */
  rawRows(): readonly AnalyticsRawSession[] {
    return this.parts.store.rows().map(row => row.raw);
  }

  /** The most a row can have cost at the prices of the last pass ({@link highestCostOf}); `null` when nobody can say, or before a pass. */
  highestCostOf(row: AnalyticsRawSession): number | null {
    return this.catalog === undefined ? null : highestCostOf(row, this.catalog, this.parts.clock.now());
  }

  /** Every stored row as an answer shows it, made once for the questions that come together. */
  private finishedRows(now: string): readonly AnalyticsRawSession[] {
    const atMs = Date.parse(now);
    const held = this.finished;
    if (held !== undefined && atMs >= held.atMs && atMs - held.atMs < SHARED_ROWS_MS) return held.rows;
    const rows = this.parts.store
      .rows()
      .map(row => withCostEvidence(row, this.catalog, now, this.noPrice))
      // A row that keeps its old figures because its conversation cannot be read now says so, never as a current figure.
      .map(row => {
        if (!this.keptOld.has(row.id)) return row;
        const keptForPrice = this.keptOld.get(row.id);
        return { ...row, keepsOldPrice: true, ...(keptForPrice === undefined ? {} : { keptForPrice }) };
      })
      .map(row => (this.keptMoved.has(row.id) ? { ...row, atLeast: true, lacksTokens: true } : row));
    this.timesMade += 1;
    this.finished = { rows, atMs, made: this.timesMade };
    this.letGoLater(this.timesMade);
    return rows;
  }

  /** Nothing is held for a page nobody looks at. The wait knows the rows by number only: rows thrown away before it ends are free at once. */
  private letGoLater(made: number): void {
    this.parts.trigger?.after?.(SHARED_ROWS_MS, () => {
      if (this.finished?.made === made) this.finished = undefined;
    });
  }

  /** The stored rows and an honest account of what they are. */
  read(): AnalyticsIndexRead {
    const status = this.parts.store.status();
    const now = this.parts.clock.now();
    this.notCounted ??= countOld(this.parts.store.ingested());
    return {
      now,
      rows: this.finishedRows(now),
      status: {
        schemaVersion: status.schemaVersion,
        sessions: status.sessions,
        tokenSessions: status.tokenSessions,
        // One transcript per stored row: every ingested session's total was folded from its own.
        transcriptSources: status.sessions,
        indexedTranscriptSources: status.tokenSessions,
        // A row whose fold was refused is PENDING, not indexed — the next pass re-attempts it.
        pendingTranscriptSources: status.refusedUsageSessions,
        notCountedAgain: this.notCounted,
        sourceErrors: this.pass?.sourceErrors ?? 0,
        refreshing: this.pending > 0,
        ...(status.lastIngestedAt === null ? {} : { lastTokenRefreshAt: status.lastIngestedAt }),
      },
    };
  }

  /**
   * The archived sessions the store holds no PROVEN row for — none, or one whose transcript could not be read (a harness still
   * loading, a reader that threw) — each read, newest first, at most {@link ARCHIVED_READS_PER_PASS} a pass; none when the source
   * cannot read one. The never-read go FIRST and the retries have only what is left of the pass's reads, so a pile of sessions with
   * nothing to show never starves an older one of its first read. `left` counts the never-read still owed, and only those ask for
   * the next pass soon. A session read without a proven row to show for it (nothing came back, the gate refused it, or its
   * transcript was refused) waits {@link REFUSAL_RETRY_MS} before it is asked again, as a live one does, and a day after
   * {@link ARCHIVED_MISSES_BEFORE_QUIET} such reads in a row. One whose older row stays only because a price is missing is not read
   * again while the price list is the same, and is due at once when it changes. A row of the current rules with a model that had no price is due when the list has that price.
   * What the map holds is pruned to the sessions still archived.
   */
  private async archivedCandidates(
    archived: readonly string[],
    stored: ReadonlyMap<string, AnalyticsIngestedMarker>,
    listed: ReadonlySet<string>,
    nowMs: number,
    catalog: readonly AnalyticsPricingRate[],
    list: string,
  ): Promise<{ readonly found: readonly AnalyticsIngestCandidate[]; readonly left: number }> {
    const read = this.parts.candidates.candidate;
    if (read === undefined) return { found: [], left: 0 };
    const still = new Set(archived);
    for (const id of this.archivedMisses.keys())
      if (!still.has(id) || isSettled(stored.get(id))) this.archivedMisses.delete(id);
    const fresh: string[] = [];
    const old: string[] = [];
    const retries: string[] = [];
    for (const id of archived) {
      const row = stored.get(id);
      if (isSettled(row) || listed.has(id)) continue;
      const missed = this.archivedMisses.get(id);
      const gap = row?.hasUsage === true && !countedTheOldWay(row) ? row.noPrice : undefined;
      // Only a price can change this row, so each list is asked once whether it has that price. One whose read was refused (no `list`)
      // waits its time below.
      if (gap !== undefined && (missed === undefined || missed.list !== undefined)) {
        if (missed?.list === list) continue;
        if (listClosesGap(gap, row?.finishedAt, catalog)) old.push(id);
        else this.archivedMisses.set(id, { atMs: nowMs, count: 0, list });
      } else if (missed === undefined) (countedTheOldWay(row) ? old : stored.has(id) ? retries : fresh).push(id);
      else if (missed.list !== undefined) {
        if (missed.list !== list) old.push(id);
      } else if (
        nowMs - missed.atMs >=
        (missed.count >= ARCHIVED_MISSES_BEFORE_QUIET ? ARCHIVED_QUIET_MS : REFUSAL_RETRY_MS)
      )
        retries.push(id);
    }
    // The never-read go first, then the rows counted the old way (newest first, as `archived` is), and the retries have only what is
    // left of the pass's reads. An old row is read again through the read-only door, so its ferret stays archived.
    const take = [...fresh, ...old, ...retries].slice(0, ARCHIVED_READS_PER_PASS);
    const found: AnalyticsIngestCandidate[] = [];
    for (const id of take) {
      // Every read is a miss until a pass stores a proven row for it (and the entry goes then).
      this.archivedMisses.set(id, { atMs: nowMs, count: (this.archivedMisses.get(id)?.count ?? 0) + 1 });
      const candidate = await read.call(this.parts.candidates, id);
      if (candidate !== undefined) found.push(candidate);
      // Its record cannot be read: an old count cannot be made anew now, so it is kept, it does not wait.
      else if (countedTheOldWay(stored.get(id))) this.keptOld.set(id);
    }
    return { found, left: Math.max(0, fresh.length + old.length - ARCHIVED_READS_PER_PASS) };
  }

  private async sweep(): Promise<AnalyticsIngestSummary> {
    // Before the list is read: a price written from here on asks for a pass of its own.
    this.priceWait = false;
    this.pricedWith = undefined;
    const catalog = await this.parts.pricing();
    this.catalog = catalog;
    this.outdated();
    this.noPrice = await this.parts.noPriceReasons?.().catch(() => undefined);
    this.outdated();
    const pricingFingerprint = analyticsPricingCatalogFingerprint(catalog);
    this.pricedWith = pricingFingerprint;
    const stored = this.parts.store.ingested();
    // The live list FIRST and the archive after: a session archived between the two reads is in the second, and one archived
    // before the first is in the second too, so it can never be in neither (the reverse order drops its row).
    const listed = await this.parts.candidates.listCandidates();
    const archived = this.parts.candidates.archived === undefined ? [] : this.parts.candidates.archived();
    // ONE reading of the clock for the whole pass: the miss times of the archived reads and the refusal waits of the folds are
    // then measured from the same instant, so passes exactly a retry apart never count a try that was held back.
    let passMs: number | undefined;
    const passNowMs = (): number => (passMs ??= Date.parse(this.parts.clock.now()));
    const brought =
      archived === undefined
        ? { found: [], left: 0 }
        : await this.archivedCandidates(
            archived,
            stored,
            new Set(listed.map(each => each.id)),
            passNowMs(),
            catalog,
            pricingFingerprint,
          );
    const candidates = [...listed, ...brought.found];
    const gateRefusals: Partial<Record<AnalyticsIngestRefusal, number>> = {};
    const admitted: AdmittedCandidate[] = [];

    for (const candidate of candidates) {
      const gate = gateAnalyticsIngest(candidate);
      if (gate.kind === 'refused') {
        gateRefusals[gate.reason] = (gateRefusals[gate.reason] ?? 0) + 1;
        if (countedTheOldWay(stored.get(candidate.id))) this.keptOld.set(candidate.id);
        continue;
      }
      const session = {
        ...candidate,
        createdAt: gate.createdAt,
        finishedAt: gate.finishedAt,
        status: gate.status,
        stalled: gate.status === 'stalled',
        failed: gate.status === 'failed',
        completed: gate.status === 'completed',
      };
      admitted.push({ candidate, session, signature: analyticsIngestSignature(session, pricingFingerprint) });
    }

    /**
     * A stored row whose session is no longer an ingestable one is DROPPED, for two different reasons
     * that both come down to the records being authoritative.
     *
     * The session's documents are gone — an index outliving them would answer for a fleet that is not
     * there. Or the session is no longer finished: a revive puts a stopped session back to work, and
     * the totals ingested when it ended are no longer its final ones. Keeping that row would report a
     * running session's spend as a completed run's, and the next pass will ingest it again when it
     * ends for real.
     */
    const live = new Set(admitted.map(entry => entry.session.id));
    // An archived session's stored row is as true as it was when the session ended: it left the list, not the disk. And when
    // the archive is not known, nothing may be told from "gone": every stored row stays for this pass.
    for (const id of archived ?? stored.keys()) if (stored.has(id)) live.add(id);
    const going = [...stored.keys()].filter(id => !live.has(id));
    // Only an id in NEITHER list is asked about: a listed one that is not an ended session (a revive) goes as it always did.
    const listedIds = new Set(listed.map(each => each.id));
    const unlisted = going.filter(id => !listedIds.has(id));
    const answer =
      unlisted.length === 0 || this.parts.candidates.gone === undefined
        ? undefined
        : await this.parts.candidates.gone(unlisted);
    const kept =
      this.parts.candidates.gone === undefined
        ? new Set<string>()
        : new Set(unlisted.filter(id => !(answer ?? []).includes(id)));
    const forgotten = going.filter(id => !kept.has(id));
    for (const id of kept) {
      live.add(id);
      // Its record cannot be read now, so an old count cannot be made anew: it is kept, it does not wait.
      if (countedTheOldWay(stored.get(id))) this.keptOld.set(id);
    }
    this.admitted = live;
    if (forgotten.length > 0) {
      this.parts.store.forget(forgotten);
      this.outdated();
    }
    for (const id of forgotten) {
      this.keptOld.delete(id);
      this.keptMoved.delete(id);
    }

    // A floor made at a record that was not whole (a last line still being written) is read again, every FLOOR_RETRY_MS, a few times.
    const retryAt = this.pausedFloors.size > 0 ? passNowMs() : 0;
    const stale = admitted.filter(entry => {
      const marker = stored.get(entry.session.id);
      const paused = this.pausedFloors.get(entry.session.id);
      if (paused !== undefined && paused.count < FLOOR_RETRIES && retryAt - paused.atMs >= FLOOR_RETRY_MS) return true;
      return !(sameSignature(marker?.signature, entry.signature) && marker?.hasUsage === true);
    });
    // A row that is no longer stale (its price went back, its session ran again) keeps nothing. A row the pass does not look at (an
    // ARCHIVED ferret leaves the live list) keeps its mark: its number is still the old one.
    const staleIds = new Set(stale.map(entry => entry.session.id));
    const lookedAt = new Set(admitted.map(entry => entry.session.id));
    // Already counted with this very list (the daemon has restarted since): it waits for another one.
    for (const [id, missed] of this.archivedMisses)
      if (lookedAt.has(id) && !staleIds.has(id))
        this.archivedMisses.set(id, { ...missed, count: 0, list: pricingFingerprint });
    for (const id of this.keptOld.keys())
      if (lookedAt.has(id) && !staleIds.has(id)) {
        this.keptOld.delete(id);
        this.keptMoved.delete(id);
      }
    // Read only when something could be deferred, so a pass with nothing stale reads the clock once.
    const nowMs = stale.length === 0 ? 0 : passNowMs();
    const pending = stale.filter(entry => {
      const marker = stored.get(entry.session.id);
      const refused = this.refusals.get(entry.session.id);
      // A row that holds figures never matches a NEW signature (a price edit moves them all), yet a refused re-read of it stands for
      // the same wait: it is not read on every pass.
      return !(
        (sameSignature(marker?.signature, entry.signature) || marker?.hasUsage === true) &&
        refused?.signature === entry.signature &&
        // A refused read waits; a SUCCESSFUL read that was kept (the price is off the list, the file is shorter) does not repeat at all
        // while the signature stands: it moves with the price list and with the end time.
        (refused.settled === true || nowMs - refused.atMs < REFUSAL_RETRY_MS)
      );
    });

    // A ferret that ended during a long recount is counted BEFORE the old rows: the rows never stored come first, the newest ended
    // first among them (the live list is oldest first). With 3,000 rows waiting it would otherwise show no figures for a quarter hour.
    const endedAt = (entry: AdmittedCandidate): number =>
      Date.parse(String(entry.session.finishedAt ?? entry.session.createdAt));
    const never = (entry: AdmittedCandidate): number => (stored.has(entry.session.id) ? 1 : 0);
    const ordered = [...pending].sort((a, b) => never(a) - never(b) || (endedAt(b) || 0) - (endedAt(a) || 0));
    const due = ordered.slice(0, Math.max(1, this.parts.readsPerPass ?? ordered.length));
    // One that fell behind this pass's cap was not tried: an archived one is due again at the next pass, not after a miss's wait.
    for (const entry of ordered.slice(due.length)) this.archivedMisses.delete(entry.session.id);
    let sourceErrors = 0;
    let usageRefused = 0;
    let keptProven = 0;
    const rows: AnalyticsStoredSession[] = [];
    // At least one per batch, so a misconfigured concurrency is a slow pass rather than a loop that
    // never advances.
    const batchSize = Math.max(1, this.parts.concurrency);
    for (let start = 0; start < due.length; start += batchSize) {
      const batch = await Promise.all(
        due.slice(start, start + batchSize).map(async entry => await this.materialize(entry, catalog)),
      );
      for (const [index, result] of batch.entries()) {
        if (result.sourceError) sourceErrors += 1;
        const entry = due[start + index];
        // A stored row WITH figures (a proven total, or one carried over from schema 4) is the only evidence left of what that session
        // spent: a read that is refused (a price edit sent it to be read again and Claude has cleaned its transcript up, a harness that
        // is not loaded yet) leaves it exactly as it is, whatever its signature; and a read of the same session that finds FEWER tokens
        // (whatever its end time) does not replace a proven row of the CURRENT rules either (the transcript was cut or replaced: what was
        // counted stays whole, never silently shrunk; old-way rows may rightly shrink). Only a read that succeeds with at least as much
        // replaces it. ONE rule: the row keeps its figures and its price, and says so (`keepsOldPrice`).
        const marker = entry === undefined ? undefined : stored.get(entry.session.id);
        const shrank =
          marker !== undefined &&
          marker.hasUsage &&
          isCurrentRulesSignature(marker.signature) &&
          result.row.usageRefusal === null &&
          typeof marker.tokens === 'number' &&
          (result.row.raw.tokens ?? 0) < marker.tokens;
        // A STORED COST IS NEVER REPLACED BY LESS THAN IT SAYS BECAUSE A PRICE IS MISSING. A price list that LOSES a model (an edit)
        // must not take away dollars a row already shows, whatever rules counted it: old ferrets are the ones whose models leave the
        // list, and their amount stands nowhere else. An old-way row then stays whole, tokens and dollars together, and says that it
        // keeps an older count (its tokens alone may rightly shrink, see `shrank`). The model is off the list
        // NOW, but what was spent was priced when it was counted. The row keeps its figures and says so, and comes back to a read the
        // day the price returns (the signature moves with the list).
        // Also when only SOME models leave the list: the new reading then has calls with NO PRICE and its dollars are fewer than the
        // stored ones. A price CUT with every call priced replaces the row, and so does a floor made for another reason (a cache write
        // with no split by lifetime): only a call without a price says that the price is what is missing. (A row with an unpriced
        // model that also gets a price cut keeps the old amount: declared.) A stored $0 (a free model) is no amount that could be lost.
        const newDollars = result.row.raw.equivalentApiCostUsdMicros;
        const priceLost =
          marker !== undefined &&
          marker.hasUsage &&
          typeof marker.dollars === 'number' &&
          marker.dollars > 0 &&
          result.row.usageRefusal === null &&
          (newDollars === null || (result.unpriced && newDollars < marker.dollars));
        const kept =
          entry !== undefined && (shrank || priceLost || (result.row.usageRefusal !== null && holdsFigures(marker)));
        if (kept) keptProven += 1;
        if (entry !== undefined) {
          if (kept) this.keptOld.set(entry.session.id, shrank ? undefined : result.lacksPriceOf);
          else this.keptOld.delete(entry.session.id);
          // A ferret's spend never falls, whatever its end time: the larger row stands. When the end time MOVED, the row cannot hold
          // what was spent since, so it says "at least".
          if (kept && marker?.finishedAt !== result.row.finishedAt) this.keptMoved.set(entry.session.id);
          else this.keptMoved.delete(entry.session.id);
        }
        // The read was whole, so only a price can be missing: an archived one waits for another price list, not for a time.
        const missed = this.archivedMisses.get(entry?.session.id ?? '');
        if (entry !== undefined && missed !== undefined && result.row.usageRefusal === null)
          this.archivedMisses.set(entry.session.id, { ...missed, count: 0, list: pricingFingerprint });
        if (result.row.usageRefusal !== null && !kept) usageRefused += 1;
        // A read that succeeds replaces the row WHOLE: tokens and dollars are one reading (a carried row's old dollars beside
        // freshly counted tokens was a mixed row, right tokens with the old price and the mark lost).
        if (!kept) rows.push(result.row);
        if (entry === undefined) continue;
        // The wait before such a floor is read again: it counts reads, and ends on a read that is not paused.
        const earlier = entry === undefined ? undefined : this.pausedFloors.get(entry.session.id);
        if (result.again && !kept)
          this.pausedFloors.set(entry.session.id, { count: (earlier?.count ?? 0) + 1, atMs: nowMs });
        else this.pausedFloors.delete(entry.session.id);
        if (kept || (result.row.usageRefusal !== null && READ_REFUSALS.has(result.row.usageRefusal)))
          this.refusals.set(entry.session.id, {
            signature: entry.signature,
            atMs: nowMs,
            ...(kept && result.row.usageRefusal === null ? { settled: true as const } : {}),
          });
        else this.refusals.delete(entry.session.id);
      }
    }
    if (rows.length > 0) {
      this.parts.store.upsert(rows);
      this.outdated();
    }
    this.notCounted = countOld(this.parts.store.ingested());
    // A pass that stopped at its read cap is followed soon by the next, until the backlog is read.
    if (pending.length > due.length || brought.left > 0) this.parts.trigger?.nudge(ANALYTICS_CATCH_UP_MS);

    return {
      examined: candidates.length,
      gateRefused: candidates.length - admitted.length,
      gateRefusals,
      ingested: rows.length,
      unchanged: admitted.length - stale.length,
      deferred: stale.length - pending.length,
      postponed: pending.length - due.length + brought.left,
      usageRefused,
      keptProven,
      sourceErrors,
      forgotten: forgotten.length,
      completedAt: this.parts.clock.now(),
    };
  }

  /**
   * One session's row, priced at the instant it is written.
   *
   * THE PRICE IS SNAPSHOTTED HERE, not computed when a query runs, and the rate that produced it is
   * stored beside the cost. That is what stops an operator's later catalog edit from silently rewriting
   * what last month cost.
   *
   * A transcript read that RAISES is treated as an unreadable transcript, not as an empty one, and it
   * is counted separately so the index can report that a source failed rather than reporting a fleet
   * that spent nothing.
   */
  private async materialize(
    entry: AdmittedCandidate,
    catalog: readonly AnalyticsPricingRate[],
  ): Promise<{
    readonly row: AnalyticsStoredSession;
    readonly sourceError: boolean;
    readonly again: boolean;
    readonly unpriced: boolean;
    /** The model without a price, when every token was read and a price is all that is missing. */
    readonly lacksPriceOf: string | undefined;
  }> {
    // The catalog's alias groups have to reach the FOLD, not just the pricing step after it: the fold
    // is where two spellings become one identity or a mixed-model refusal, and a refusal decided
    // without them is one nothing downstream can reverse.
    const aliasGroups = analyticsCatalogAliasGroups(catalog);
    const { id } = entry.session;
    const documents = await this.parts.candidates.evidence?.(id).catch(() => undefined);
    const folded = await this.parts.folds.foldFor(id, aliasGroups, catalog).catch(() => undefined);
    const { usage: fold, activity } = folded ?? foldAnalyticsTurns(undefined, aliasGroups);
    const derived = deriveAnalyticsSessionRecord(
      {
        ...entry.session,
        ...(documents === undefined
          ? {}
          : { ...documents, selectedModel: documents.selectedModel ?? entry.session.selectedModel }),
        usage: fold.kind === 'usage' ? fold.usage : null,
        activity,
      },
      catalog,
    );
    const unpriced = fold.kind === 'usage' && fold.unpriced === true;
    const wholeTokens = fold.kind === 'usage' && (fold.floor !== true || fold.wholeTokens === true);
    return {
      sourceError: folded === undefined,
      again: fold.kind === 'usage' && fold.again === true,
      unpriced,
      lacksPriceOf:
        unpriced && wholeTokens && derived.pricing?.kind === 'unpriced' ? derived.pricing.identity?.modelId : undefined,
      row: {
        raw: derived.raw,
        finishedAt: entry.session.finishedAt,
        usageRefusal: fold.kind === 'refused' ? fold.reason : null,
        pricing: derived.pricing,
        signature:
          fold.kind === 'usage' && fold.floor === true
            ? floorSignature(entry.signature, fold.wholeTokens === true)
            : entry.signature,
        ingestedAt: this.parts.clock.now(),
      },
    };
  }
}
