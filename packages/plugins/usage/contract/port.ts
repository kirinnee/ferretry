import { definePort } from '@ferretry/kernel/contract';
import type { AnalyticsResponse } from './analytics.ts';
import type { BudgetsView, LoginPause } from './budget.ts';
import type { LoginId, ProviderQuotaReading } from './common.ts';
import type { SessionSpend } from './context.ts';
import type { PerformanceProfileView } from './performance.ts';
import type {
  AnalyticsPricingPatch,
  AnalyticsPricingSyncApply,
  AnalyticsPricingSyncPreview,
  AnalyticsPricingSyncPreviewRequest,
  AnalyticsPricingView,
} from './pricing.ts';
import type { SpentToday, SpentTodayRequest, UsageFeedView, UsageLoginReading, UsageReadingsRequest } from './spend.ts';

export interface FeedRead {
  /** Somebody is looking (the app polling while a quota is on screen): environment logins' provider quotas may be read. */
  readonly watched: boolean;
}

/** A limit a live ferret's pane proves (the provider's reading cannot see it), one row per login or runtime: the unbounded one outranks a timed one, the latest reset wins; derived each read, so it ends with the last limited ferret. `notice` is the harness's own sentence; `retryAt` is epoch ms. */
export interface PaneLimitView {
  readonly login?: string;
  readonly runtime?: string;
  readonly notice: string;
  readonly spend: boolean;
  readonly retryAt?: number;
}

/** What Packs, Warden, Logins' views and the app read from Usage (§2.3). Reads only, apart from the owner's rate catalog; nothing returns a token. */
export interface UsageApi {
  /** The zone of the owner device last in use (never usage.yaml); the host zone until one reports; `undefined` while the stored file is damaged and none has reported this run (reminders stay quiet). */
  reminderTimeZone(): Promise<string | undefined>;
  /** Percent of the 5-hour/weekly quota left (the tighter of the two), or `undefined` when unknown. */
  headroomPercent(login: string): Promise<number | undefined>;
  /** One cached reading per daemon, shared by every reader. */
  feed(read: FeedRead): Promise<UsageFeedView>;
  /** Synchronous and memory-only: `start.decide` and Packs call it on every start/recommend. */
  pauses(): readonly LoginPause[];
  pauseOf(login: LoginId): LoginPause | undefined;
  paneLimits(): Promise<readonly PaneLimitView[]>;
  /** What one finished session cost in dollars from its own transcript, or `undefined` before analytics has priced it. A keyed read of that session only. */
  sessionCostUsd(session: string): Promise<number | undefined>;
  budgets(): Promise<BudgetsView>;
  quota(login: LoginId): Promise<ProviderQuotaReading | undefined>;
  /** Shared steady-read job: busy logins every 15 seconds, idle hourly; native readings keep their provenance. */
  readings(request: UsageReadingsRequest): Promise<readonly UsageLoginReading[]>;
  /** `session` scopes the query to a ferret; `timeZone` is the zone days are read in. */
  insights(request: {
    readonly query?: string;
    readonly session?: string;
    readonly timeZone?: string;
  }): Promise<AnalyticsResponse>;
  /** Whole micros, or `unknown` and why, never a guessed zero. Folders match by whole path segments inside Usage; a caller writes no query. */
  spentToday(request: SpentTodayRequest): Promise<SpentToday>;
  /** What each session has spent so far (the Context view's figures), answered AT ONCE from cached folds, never reading a transcript; what is missing is read afterwards by one bounded reader. The caller has checked who may see them. */
  sessionSpend(sessions: readonly string[]): Promise<ReadonlyMap<string, SessionSpend>>;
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
