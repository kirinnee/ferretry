import {
  BUSY_USAGE_READ_MS,
  IDLE_USAGE_READ_MS,
  type LoginId,
  type LoginView,
  type ProviderQuotaReading,
  type UsageLoginReading,
  type UsageReadingsRequest,
} from '../../../contract/index.ts';
import { usageReadDue } from './read-due.ts';
import { withProviderQuota } from '../usage/provider-quota/account.ts';

/** One entry per login; a busy id outside the requested set cannot start a read. */
export function usageReadCadences(request: UsageReadingsRequest): readonly UsageReadCadence[] {
  const busy = new Set(request.busy);
  return [...new Set(request.logins)].map(login => ({
    login,
    everyMs: busy.has(login) ? BUSY_USAGE_READ_MS : IDLE_USAGE_READ_MS,
  }));
}

/** A cache lookup does not make a native reading fresh, nor a transcript estimate a provider measurement. */
export function usageLoginReading(
  login: LoginId,
  native: (Pick<LoginView, 'store'> & Partial<Pick<LoginView, 'usage'>>) | undefined,
  provider?: ProviderQuotaReading,
): UsageLoginReading {
  if (native?.store !== 'environment')
    return {
      login,
      source: 'cached-native',
      ...(native === undefined ? {} : { reading: native.usage }),
    };
  return {
    login,
    source: 'provider',
    ...(provider === undefined ? {} : { reading: withProviderQuota({ fiveHour: {}, weekly: {} }, provider) }),
    ...(provider?.via === 'endpoint' ? { freshAt: provider.at } : {}),
  };
}

/** One login's cadence, supplied by the caller's policy. */
export interface UsageReadCadence {
  readonly login: string;
  readonly everyMs: number;
}

/** Attempt times belong to the running daemon, including reads that did not answer. */
interface UsageReadHistory {
  lastAttempt(login: string): number | undefined | Promise<number | undefined>;
  recordAttempt(login: string, at: number): void;
  failures(login: string): number;
  recordResult(login: string, succeeded: boolean): void;
}

export interface SteadyUsageReadsDeps {
  readonly history: UsageReadHistory;
  readonly clock: { nowMs(): number };
  /** Refresh one login; keeping the last good reading is the reader's responsibility. */
  read(login: string, everyMs: number): Promise<boolean | void>;
}

/** One in-flight task per login; scheduling and cached reads never wait for an endpoint. */
export class SteadyUsageReads {
  readonly #pending = new Set<string>();

  constructor(private readonly deps: SteadyUsageReadsDeps) {}

  async run(cadences: readonly UsageReadCadence[]): Promise<void> {
    const intervals = new Map<string, number>();
    for (const { login, everyMs } of cadences) intervals.set(login, Math.min(intervals.get(login) ?? everyMs, everyMs));
    for (const [login, everyMs] of intervals) {
      if (this.#pending.has(login)) continue;
      this.#pending.add(login);
      void this.#runLogin(login, everyMs).finally(() => this.#pending.delete(login));
    }
  }

  async #runLogin(login: string, everyMs: number): Promise<void> {
    let attempted = false;
    let succeeded = false;
    try {
      const last = await this.deps.history.lastAttempt(login);
      const now = this.deps.clock.nowMs();
      const failures = this.deps.history.failures(login);
      const retryMs = Math.min(IDLE_USAGE_READ_MS, everyMs * 2 ** failures);
      if (!usageReadDue(last, now, retryMs, failures === 0)) return;
      this.deps.history.recordAttempt(login, now);
      attempted = true;
      succeeded = (await this.deps.read(login, everyMs)) !== false;
      this.deps.history.recordResult(login, succeeded);
    } catch {
      if (attempted) this.deps.history.recordResult(login, false);
    } finally {
      // Successful cadence counts from start; failed reads back off from completion.
      if (attempted && !succeeded) this.deps.history.recordAttempt(login, this.deps.clock.nowMs());
    }
  }
}
