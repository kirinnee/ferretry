import type { SerialExecutor } from '../ports.ts';
import {
  BUSY_USAGE_READ_MS,
  IDLE_USAGE_READ_MS,
  type LoginId,
  type LoginView,
  type ProviderQuotaReading,
  type UsageLoginReading,
  type UsageReadingsRequest,
} from '../../../contract/index.ts';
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
  native: LoginView | undefined,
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
export interface UsageReadHistory {
  lastAttempt(login: string): number | undefined;
  recordAttempt(login: string, at: number): void;
  failures(login: string): number;
  recordResult(login: string, succeeded: boolean): void;
}

export interface SteadyUsageReadsDeps {
  readonly history: UsageReadHistory;
  readonly clock: { nowMs(): number };
  readonly exclusive: SerialExecutor;
  /** Refresh one login; keeping the last good reading is the reader's responsibility. */
  read(login: string): Promise<boolean | void>;
}

/**
 * One Usage job executes a caller's cadence policy. Overlapping ticks share the exclusive runner;
 * an unanswered read still consumes its interval, and one rejected login does not stop its peers.
 */
export class SteadyUsageReads {
  constructor(private readonly deps: SteadyUsageReadsDeps) {}

  async run(cadences: readonly UsageReadCadence[]): Promise<void> {
    const now = this.deps.clock.nowMs();
    await this.deps.exclusive.runExclusive(async () => {
      const intervals = new Map<string, number>();
      for (const { login, everyMs } of cadences)
        intervals.set(login, Math.min(intervals.get(login) ?? everyMs, everyMs));
      const due: string[] = [];
      for (const [login, everyMs] of intervals) {
        const last = this.deps.history.lastAttempt(login);
        const retryMs = Math.min(IDLE_USAGE_READ_MS, everyMs * 2 ** this.deps.history.failures(login));
        if (last !== undefined && now - last < retryMs) continue;
        this.deps.history.recordAttempt(login, now);
        due.push(login);
      }
      await Promise.allSettled(
        due.map(async login => {
          try {
            this.deps.history.recordResult(login, (await this.deps.read(login)) !== false);
          } catch {
            this.deps.history.recordResult(login, false);
          } finally {
            // A slow request is shared by overlapping callers; its completion starts the next interval.
            this.deps.history.recordAttempt(login, this.deps.clock.nowMs());
          }
        }),
      );
    });
  }
}
