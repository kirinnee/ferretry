import { loginBilling } from '@ferretry/plugin-logins/contract';
import { type AccountUsage, type LoginUsageWindow, type LoginView, quotaNow } from '../../../contract/index.ts';
import type { PaneLimit } from './pane-limit.ts';
import { providerAccountFields } from './provider-quota/account.ts';
import type { UsageSourcePort } from './types.ts';

/**
 * The daemon's own quota feed, read from what the account model's credentials already know.
 *
 * Every number here is Logins' one record of the login (a ferret at work, the 15-minute clock or a person's
 * Check now brought it), read back from the credentials surface's own list, which makes no network call. So
 * the feed adds no probe of its own: a session's quota, the advisor, Warden autoMigrate and every scraper
 * read the same reading the logins list shows.
 */
export interface CredentialUsageSourceDeps {
  /** The daemon's clock: a window that was full when it was read is not full after it has refilled. */
  now(): number;
  /** Whether unattended usage collection is switched on (`usage.enabled`), read per refresh. */
  enabled(): Promise<boolean>;
  /** The credentials surface's list: status words and usage windows, from what is already known. */
  credentials(): Promise<readonly LoginView[]>;
  /**
   * The limits live sessions' panes prove, by agent (executable name). Absent: none are read. A failure
   * is no limits, not a failed feed: the pane evidence only ever adds a limit the provider did not say.
   */
  limits?(): Promise<ReadonlyMap<string, PaneLimit>>;
}

/**
 * A failure is `undefined`, never `[]`. An unreadable configuration, an unreadable manifest and a
 * credential list that refused all mean this source could not answer — not that the fleet has no
 * accounts — so the feed keeps its last good snapshot and tries the next source instead.
 */
export class CredentialUsageSource implements UsageSourcePort {
  constructor(private readonly deps: CredentialUsageSourceDeps) {}

  async read(signal?: AbortSignal): Promise<readonly AccountUsage[] | undefined> {
    if (signal?.aborted === true) return undefined;
    try {
      // `usage.enabled: false` turns off UNATTENDED collection, which is what this feed is.
      if (!(await this.deps.enabled())) return undefined;
      const list = await this.deps.credentials();
      const limits = await this.deps.limits?.().catch(() => undefined);
      return credentialUsageRows(list, this.deps.now(), limits);
    } catch {
      return undefined;
    }
  }
}

/** Each login as a feed row, under its id, carrying its reading. */
export function credentialUsageRows(
  credentials: readonly LoginView[],
  nowMs: number,
  paneLimits: ReadonlyMap<string, PaneLimit> = new Map(),
): readonly AccountUsage[] {
  return credentials.map(credential => usageRow(credential.id, credential, nowMs, paneLimits.get(credential.id)));
}

/** A window's percentage as the feed carries it: bounded to 100, and absent when nobody measured it. */
const percent = (window: LoginUsageWindow): number | undefined =>
  window.usedPercent === undefined ? undefined : Math.min(100, window.usedPercent);

const resetAt = (window: LoginUsageWindow): number | undefined =>
  window.resetsAt === undefined ? undefined : Date.parse(window.resetsAt);

/**
 * One credential's reading as one runtime's row.
 *
 * `checking` states nothing about availability: a check in flight has not concluded, and saying
 * "available" for it would be the benign reading of absent evidence. Its last numbers stay in the row, and
 * the feed is shared for two seconds only, so such a row does not outlive its check.
 *
 * `needs_sign_in` is a proven unavailability for `auth`. An absent window is an absent field, never `0%`.
 *
 * `atLimit` is as of `nowMs`: a window that has refilled since the reading holds nobody back.
 *
 * An environment login's provider quota (`usage.provider`) adds what only it can say — money left,
 * this month's transcript cost, and an at-limit the provider itself reported.
 */
function usageRow(agent: string, credential: LoginView, nowMs: number, limit?: PaneLimit): AccountUsage {
  const word = credential.status.word;
  const known = word !== 'checking';
  const signedIn = word === 'ready' || word === 'refresh_due';
  const fiveHour = percent(credential.usage.fiveHour);
  const weekly = percent(credential.usage.weekly);
  const fiveHourReset = resetAt(credential.usage.fiveHour);
  const weeklyReset = resetAt(credential.usage.weekly);
  // Full when it was read, and not refilled since: a login that rests with an old reading has room again once its window turned over.
  const full = quotaNow(
    {
      fiveHourPercent: fiveHour,
      weeklyPercent: weekly,
      fiveHourResetAt: fiveHourReset,
      weeklyResetAt: weeklyReset,
      readAt: credential.usage.at,
      atLimit: fiveHour === 100 || weekly === 100,
    },
    nowMs,
  ).atLimit;
  return {
    agent,
    ok: known,
    ...(known
      ? {
          authOk: signedIn,
          availability: signedIn ? 'available' : 'unavailable',
          unavailable: !signedIn,
          ...(signedIn ? {} : { unavailableReason: 'auth' as const }),
          atLimit:
            full ||
            (credential.usage.provider?.via === 'endpoint' && credential.usage.provider.exhausted) ||
            limit !== undefined,
        }
      : {}),
    // A pane that says the login is spent outranks a feed that has not noticed. Only a signed-in login
    // is relabelled: a rejected credential stays an `auth` problem for a person to fix.
    ...(known && signedIn && limit?.spend === true
      ? { availability: 'unavailable' as const, unavailable: true, unavailableReason: 'spend_limit' as const }
      : {}),
    ...(known && signedIn && limit?.retryAt !== undefined ? { retryAt: limit.retryAt } : {}),
    ...(fiveHour === undefined ? {} : { fiveHourPercent: fiveHour }),
    ...(weekly === undefined ? {} : { weeklyPercent: weekly }),
    ...(fiveHourReset === undefined ? {} : { fiveHourResetAt: fiveHourReset }),
    ...(weeklyReset === undefined ? {} : { weeklyResetAt: weeklyReset }),
    billing: loginBilling(credential),
    ...(credential.usage.at === undefined ? {} : { readAt: credential.usage.at }),
    ...(credential.usage.provider === undefined ? {} : providerExtras(credential.usage.provider)),
  };
}

/** The provider reading's money fields; its windows already rode in on `fiveHour` and `weekly`. */
function providerExtras(reading: NonNullable<LoginView['usage']['provider']>): Partial<AccountUsage> {
  const { balance, spendUsd } = providerAccountFields(reading);
  return { ...(balance === undefined ? {} : { balance }), ...(spendUsd === undefined ? {} : { spendUsd }) };
}
