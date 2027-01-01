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
 *   - an auth failure is not a quota. `authOk === false` means the login
 *     needs a person (a sign-in, or its key), which is a different problem and says so.
 *   - AT LIMIT is not merely "100%". It is the state that stops work, so it
 *     takes the one piece of real colour and weight in this component.
 *
 * Muted by default: this is reference information, not an alert. It only takes
 * colour once a window is actually running out.
 */

import { type ProviderQuotaBalance, type QuotaMeaning, quotaWords } from '@ferretry/plugin-logins/contract';
import { cn } from '@ferretry/app/ui';
import { quotaNow, rowNow } from '../../contract/index.ts';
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
  readonly retryAt?: number;
  /** When this login's reading was taken, when the daemon knows it. */
  readonly readAt?: string;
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
 * needs signing in. Unknown is not high, so a record with no figures never is, and neither is a window that has refilled since.
 */
export function quotaReaches(
  read: Quota | null | undefined,
  minPercent: number,
  now = browserClock.now().getTime(),
): boolean {
  if (!read) return false;
  const quota = rowNow(read, now);
  if (quota.authOk === false || quota.atLimit === true) return true;
  return Math.max(quota.fiveHourPercent ?? 0, quota.weeklyPercent ?? 0) >= minPercent;
}

/**
 * The quota a list row's chip draws at `minPercent`: the ONE window that is running out most ("5h 72%", not "5h 72% · 1w 88%"), so the
 * chip stays tiny and its width is known (the 5-hour window on a tie). `null` when nothing reaches it (`quotaReaches`).
 */
export function quotaChip(
  read: Quota | null | undefined,
  minPercent: number,
  now = browserClock.now().getTime(),
): Quota | null {
  if (!read || !quotaReaches(read, minPercent, now)) return null;
  const quota = rowNow(read, now);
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
  // At limit or signed out with no figure reaching it: the readout's own sentence ("at limit", "login needs you") stands alone.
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

/** One window for the tooltip: what was used, how old that is, and when it refills; or that it has refilled and nobody read it since. */
const windowTitle = (name: string, meaning: QuotaMeaning, resetsIn: string | null, now: number): string | null => {
  if (meaning.kind === 'never-read' || meaning.kind === 'no-number') return null;
  // A reading that carries no time says only its number.
  const words =
    meaning.kind === 'live' && meaning.age === undefined
      ? `${String(meaning.usedPercent)}% used`
      : quotaWords(meaning, now);
  return `${name} ${words}${meaning.kind === 'live' && resetsIn !== null ? ` · resets in ${resetsIn}` : ''}`;
};

export interface QuotaReadoutProps {
  readonly quota: Quota | null;
  /** Say in the line itself how old a reading of an hour or more is. Off for a list row's chip, whose width is counted; its tooltip says it. */
  readonly showAge?: boolean;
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
  showAge = true,
  showUnknown = false,
  now = browserClock.now().getTime(),
}: QuotaReadoutProps) {
  if (!quota) return showUnknown ? <Unknown className={className} /> : null;

  if (quota.authOk === false) {
    return (
      <span
        className={cn('mono shrink-0 text-warn', className)}
        title="Usage is not known: this login needs you. Open it under Settings › Machines › Logins."
      >
        login needs you
      </span>
    );
  }

  const read = quotaNow(quota, now);
  const five = read.fiveHour.kind === 'live' ? quota.fiveHourPercent : undefined;
  const week = read.weekly.kind === 'live' ? quota.weeklyPercent : undefined;
  const fiveRefilled = read.fiveHour.kind === 'refilled';
  const weekRefilled = read.weekly.kind === 'refilled';
  // At-limit with no percentages is still the most important thing to say, so
  // it is not folded into the unknown case. A credit-billed login with no window
  // says its money instead.
  const money = quotaMoneyText(quota);
  if (five == null && week == null && !fiveRefilled && !weekRefilled && !read.atLimit) {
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
    windowTitle('5-hour window', read.fiveHour, fiveIn, now),
    windowTitle('weekly window', read.weekly, weekIn, now),
    read.atLimit ? 'this account is AT LIMIT — work is blocked until the window resets' : null,
  ]
    .filter(Boolean)
    .join('\n');

  return (
    <span className={cn('mono inline-flex shrink-0 items-center gap-1', className)} title={title}>
      {five != null && <span className={tone(five)}>5h {five}%</span>}
      {fiveRefilled && <span>5h refilled</span>}
      {(five != null || fiveRefilled) && (week != null || weekRefilled) && <span className="text-border">·</span>}
      {week != null && <span className={tone(week)}>1w {week}%</span>}
      {weekRefilled && <span>1w refilled</span>}
      {showAge && read.old && <span data-quota-age="">· read {read.age}</span>}
      {read.atLimit && <span className="kt-label rounded-badge bg-err-bg px-1 text-err">at limit</span>}
    </span>
  );
}
