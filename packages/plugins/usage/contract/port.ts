import type { FerretId } from '@ferretry/core-ferrets/contract';
import { definePort } from '@ferretry/kernel/contract';
import type { ProviderQuotaReading } from '@ferretry/plugin-logins/contract';
import type { AnalyticsResponse } from './analytics.ts';
import type {
  AnalyticsPricingPatch,
  AnalyticsPricingSyncApply,
  AnalyticsPricingSyncPreview,
  AnalyticsPricingSyncPreviewRequest,
  AnalyticsPricingView,
} from './analytics-pricing-api.ts';
import type { LoginId } from './ids.ts';
import type { LoginPause } from './pause.ts';
import type { UsageFeedView } from './feed.ts';
import type { SessionSpend } from './context.ts';
import type { SpentToday, SpentTodayRequest } from './spend.ts';
import type { PerformanceProfileView } from './performance.ts';
import type { HelpersRead, HelpersWindow, TimeBetween, TimeBetweenRequest } from './time-between.ts';
import type { BudgetsView } from './wire.ts';
import type { UsageLoginReading, UsageReadingsRequest } from './readings.ts';

/** What the daemon-side reader of the feed knows about how the feed is being read (a watcher may cause a provider read). */
export interface FeedRead {
  /** Somebody is looking (the app polling while a quota is on screen): environment logins' provider quotas may be read. */
  readonly watched: boolean;
}

/**
 * A limit a live ferret's pane proves a login has reached: the harness announced a usage or spend limit that the
 * provider's own reading cannot see. One row per login (or, for a ferret whose record names no login, per runtime): where
 * several ferrets prove one, the unbounded one outranks a timed one and the latest reset wins. Derived from live
 * sessions each time it is read, so it ends when the last limited ferret is released, stops, or the reset time passes.
 *
 * `notice` is the harness's own sentence (read from a masked screen); `retryAt` is epoch milliseconds and absent when
 * the harness gave no time, which means the limit holds for as long as its ferrets are limited.
 */
export interface PaneLimitView {
  readonly login?: string;
  readonly runtime?: string;
  readonly notice: string;
  readonly spend: boolean;
  readonly retryAt?: number;
}

/**
 * What Packs, Warden, Logins' views and the app read from Usage (§2.3). Reads only, apart from the owner's rate
 * catalog. Nothing returns a token: a provider is asked inside Usage and only the reading comes out.
 */
export interface UsageApi {
  /** The zone of the owner device last in use, from Usage's runtime state (never usage.yaml); the host zone on a fresh install until one reports; `undefined` while the stored file is damaged and no device has reported this run (reminders stay quiet). */
  reminderTimeZone(): Promise<string | undefined>;
  /**
   * The zone an owner's device REPORTED, and only that: synchronous and memory-only (it reads no file and cannot hang or throw),
   * `undefined` until a device has reported — unlike {@link UsageApi.reminderTimeZone} it never falls back to the computer's own
   * zone. For a sentence that names a time (Warden's and Packs' refusals): reported zone, else the budget's own, else UTC named.
   * Not a read model: nobody outside the daemon needs it.
   */
  reportedTimeZone(): string | undefined;
  /** Percent of the 5-hour/weekly quota left for a login (the tighter of the two), or `undefined` when unknown. */
  headroomPercent(login: string): Promise<number | undefined>;
  /** The account-health feed: one cached reading per daemon, shared by every reader. */
  feed(read: FeedRead): Promise<UsageFeedView>;
  /** The pauses in force now (synchronous, memory-only: `start.decide` and Packs call it on every start/recommend). */
  pauses(): readonly LoginPause[];
  pauseOf(login: LoginId): LoginPause | undefined;
  /** The limits live panes prove, by login (see {@link PaneLimitView}); none when Ferrets cannot say. */
  paneLimits(): Promise<readonly PaneLimitView[]>;
  /**
   * What one finished session cost in dollars, priced from its own transcript, or `undefined` when it has no priced row
   * yet (analytics reads a transcript some time after it ends). A keyed read of that session only.
   */
  sessionCostUsd(session: string): Promise<number | undefined>;
  /** Every budgeted login's standing. */
  budgets(): Promise<BudgetsView>;
  /** The last provider quota reading for a login, when it has one. */
  quota(login: LoginId): Promise<ProviderQuotaReading | undefined>;
  /** Shared steady-read job: busy logins every 15 seconds, idle hourly; native readings retain their provenance. */
  readings(request: UsageReadingsRequest): Promise<readonly UsageLoginReading[]>;
  /** One insight query over the index; `session` scopes it to a ferret; `timeZone` is the zone days are read in. */
  insights(request: {
    readonly query?: string;
    readonly session?: string;
    readonly timeZone?: string;
  }): Promise<AnalyticsResponse>;
  /**
   * What was spent today in these folders (or on the whole machine): whole micros, or `unknown` and why, never a guessed
   * zero. Folders match by whole path segments inside Usage; a caller never writes a query. See `contract/spend.ts`.
   */
  spentToday(request: SpentTodayRequest): Promise<SpentToday>;
  /**
   * What each of these sessions has spent so far (the Context view's own figures, same fold), for a list that must not wait:
   * it answers AT ONCE from cached folds, one entry per session asked, and never reads a transcript itself. What is missing
   * or has grown is read afterwards by one bounded background reader (ferrets still running first), so the next call has it.
   * The caller has already checked who may see those sessions.
   */
  sessionSpend(sessions: readonly string[]): Promise<ReadonlyMap<string, SessionSpend>>;
  /**
   * What these ferrets did, used and cost between two times, from the folds Time and Context already hold (`contract/time-between.ts`), one
   * answer per request in their order. It reads transcripts within Pack's limits and shares its gate, so it can refuse with `time_busy`.
   * The caller has already checked who asks. Additive.
   */
  timeBetween?(requests: readonly TimeBetweenRequest[]): Promise<readonly TimeBetween[]>;
  /** Every ferret started under these in a window, the archived ones too, nearest first and at most its `limit`. Additive. */
  helpersUnder?(ferrets: readonly FerretId[], window: HelpersWindow): Promise<HelpersRead>;
  pricing(): Promise<AnalyticsPricingView>;
  patchPricing(patch: AnalyticsPricingPatch): Promise<AnalyticsPricingView>;
  previewPricing(request: AnalyticsPricingSyncPreviewRequest): Promise<AnalyticsPricingSyncPreview>;
  applyPricing(request: AnalyticsPricingSyncApply): Promise<AnalyticsPricingView>;
  startProfile(seconds: number): PerformanceProfileView;
  profile(id: string): PerformanceProfileView | undefined;
}
export const UsagePort = definePort<UsageApi>('usage');

/** The read models others and the app may call (`manifest.data.readModels`). */
export const USAGE_READ_MODELS = [
  'reminderTimeZone',
  'feed',
  'pauses',
  'paneLimits',
  'budgets',
  'quota',
  'readings',
  'insights',
  'spentToday',
  'sessionSpend',
  'pricing',
] as const;
