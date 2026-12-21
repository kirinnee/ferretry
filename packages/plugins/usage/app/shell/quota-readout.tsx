/**
 * Account quota (5-hour + weekly window) for the wrapper a session runs under.
 * Ported from kteam `ui/src/components/QuotaBadge.tsx`.
 *
 * One rendering, used by the chat header, the fleet table, the session card and
 * the folder sidebar, because "how much of this account is left" is the same
 * fact everywhere. Numbers are percent USED — same polarity as context, so
 * higher is worse.
 *
 * Three rules the daemon side already enforces and this must not undo:
 *   - unknown is not zero. A wrapper with no usage record renders an explicit
 *     "quota —", never a confident "0%".
 *   - an auth failure is not a quota. `authOk === false` means the wrapper
 *     needs logging in, which is a different problem and says so.
 *   - AT LIMIT is not merely "100%". It is the state that stops work, so it
 *     takes the one piece of real colour and weight in this component.
 *
 * Muted by default: this is reference information, not an alert. It only takes
 * colour once a window is actually running out.
 */

import type { ProviderQuotaBalance } from '@ferretry/plugin-logins/contract';
import { cn } from '@ferretry/app/ui';
import { browserClock } from '../shell.ts';

/**
 * The daemon's per-wrapper quota record, as it rides on session state — plus, for an environment
 * login whose provider bills by credit rather than by window, the money left or this month's
 * transcript cost (docs/provider-quotas.md).
 */
export type Quota = {
  readonly fiveHourPercent?: number;
  readonly weeklyPercent?: number;
  readonly fiveHourResetAt?: number;
  readonly weeklyResetAt?: number;
  readonly atLimit?: boolean;
  readonly authOk?: boolean;
  readonly balance?: ProviderQuotaBalance;
  readonly spendUsd?: number;
};

/** Money as a person reads it: "$12.34", "¥80.00". An unknown currency code is written out. */
export function formatQuotaMoney(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency, maximumFractionDigits: 2 }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency}`;
  }
}

/**
 * The money line for a credit-billed login with no window: the spend that was read ("$3.20 this month"), else the
 * balance left ("$12.34 left"). The spend is never replaced by the balance: they are different facts, and the one
 * that was actually read is the one said. `null` when neither is known — and then the caller says "unknown", never "$0".
 */
export function quotaMoneyText(quota: Pick<Quota, 'balance' | 'spendUsd'> | null | undefined): string | null {
  if (quota?.spendUsd !== undefined) return `${formatQuotaMoney(quota.spendUsd, 'USD')} this month`;
  if (quota?.balance !== undefined) return `${formatQuotaMoney(quota.balance.amount, quota.balance.currency)} left`;
  return null;
}

/** Humanised time until a window rolls over: "47m", "3h 10m", "2d". */
export function quotaResetsIn(at: number | undefined, now: number): string | null {
  if (at == null) return null;
  const ms = at - now;
  if (!Number.isFinite(ms)) return null;
  if (ms <= 0) return 'now';
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours < 10 && minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

/**
 * Whether a quota is worth a mention at `minPercent`: a window at or above it, an account at its limit, or one that
 * needs signing in. Unknown is not high, so a record with no figures never is.
 */
export function quotaReaches(quota: Quota | null | undefined, minPercent: number): boolean {
  if (!quota) return false;
  if (quota.authOk === false || quota.atLimit === true) return true;
  return Math.max(quota.fiveHourPercent ?? 0, quota.weeklyPercent ?? 0) >= minPercent;
}

/**
 * The quota a list row's chip draws at `minPercent`: the ONE window that is running out most ("5h 72%", not "5h 72% · wk 88%"), so the
 * chip stays tiny and its width is known (the 5-hour window on a tie). `null` when nothing reaches it (`quotaReaches`).
 */
export function quotaChip(quota: Quota | null | undefined, minPercent: number): Quota | null {
  if (!quota || !quotaReaches(quota, minPercent)) return null;
  const five = quota.fiveHourPercent ?? -1;
  const week = quota.weeklyPercent ?? -1;
  // At limit or signed out with BOTH windows under the line: the badge stands alone, never beside a number that is not why it is there.
  if (Math.max(five, week) < minPercent)
    return {
      ...quota,
      fiveHourPercent: undefined,
      fiveHourResetAt: undefined,
      weeklyPercent: undefined,
      weeklyResetAt: undefined,
    };
  // At limit or signed out with no figure reaching it: the readout's own sentence ("at limit", "quota auth!") stands alone.
  const fiveWins = five >= week;
  return {
    ...quota,
    ...(fiveWins
      ? { weeklyPercent: undefined, weeklyResetAt: undefined }
      : { fiveHourPercent: undefined, fiveHourResetAt: undefined }),
  };
}

function tone(percent: number): string {
  return percent >= 90 ? 'text-err' : percent >= 75 ? 'text-warn' : '';
}

function Unknown({ className }: { readonly className: string }) {
  return (
    <span
      className={cn('mono shrink-0 text-faint', className)}
      title="the fleet reports no usage for this wrapper (API-key accounts have no quota window)"
    >
      quota —
    </span>
  );
}

export interface QuotaReadoutProps {
  readonly quota: Quota | null;
  readonly className?: string;
  readonly showUnknown?: boolean;
  /**
   * Injected rather than read from the clock inside the component: the reset
   * copy is rendered output, and output a test cannot pin is output the 100%
   * ledger cannot prove.
   */
  readonly now?: number;
}

/**
 * `quota` null means nothing is known about this wrapper.
 *
 * `showUnknown` decides what that means HERE. In a table cell or a sidebar row
 * the column exists either way, so an explicit em-dash is the honest fill; in
 * the chat header an absent readout should simply take no space.
 */
export function QuotaReadout({
  quota,
  className = '',
  showUnknown = false,
  now = browserClock.now().getTime(),
}: QuotaReadoutProps) {
  if (!quota) return showUnknown ? <Unknown className={className} /> : null;

  if (quota.authOk === false) {
    return (
      <span
        className={cn('mono shrink-0 text-warn', className)}
        title="this wrapper is not logged in — the fleet reports no usage. Sign its login in under Settings › Machines › Sign-ins."
      >
        quota auth!
      </span>
    );
  }

  const five = quota.fiveHourPercent;
  const week = quota.weeklyPercent;
  // At-limit with no percentages is still the most important thing to say, so
  // it is not folded into the unknown case. A credit-billed login with no window
  // says its money instead.
  const money = quotaMoneyText(quota);
  if (five == null && week == null && quota.atLimit !== true) {
    if (money !== null) {
      return (
        <span className={cn('mono shrink-0 text-muted', className)} title={`account usage: ${money}`}>
          {money}
        </span>
      );
    }
    return showUnknown ? <Unknown className={className} /> : null;
  }

  const fiveIn = quotaResetsIn(quota.fiveHourResetAt, now);
  const weekIn = quotaResetsIn(quota.weeklyResetAt, now);
  const title = [
    five == null ? null : `5-hour window ${five}% used${fiveIn ? ` · resets in ${fiveIn}` : ''}`,
    week == null ? null : `weekly window ${week}% used${weekIn ? ` · resets in ${weekIn}` : ''}`,
    quota.atLimit ? 'this account is AT LIMIT — work is blocked until the window resets' : null,
  ]
    .filter(Boolean)
    .join('\n');

  return (
    <span className={cn('mono inline-flex shrink-0 items-center gap-1', className)} title={title}>
      {five != null && <span className={tone(five)}>5h {five}%</span>}
      {five != null && week != null && <span className="text-border">·</span>}
      {week != null && <span className={tone(week)}>wk {week}%</span>}
      {quota.atLimit && <span className="kt-label rounded-badge bg-err-bg px-1 text-err">at limit</span>}
    </span>
  );
}
