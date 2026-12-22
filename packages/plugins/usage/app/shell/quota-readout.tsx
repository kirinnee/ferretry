/** An account's quota (5-hour + weekly window, percent USED) as a small readout. Unknown is never drawn as zero. */
import { cn } from '@ferretry/app/ui';
import type { ProviderQuotaBalance } from '@ferretry/plugin-logins/contract';
import { browserClock } from '../shell.ts';

export type Quota = {
  readonly fiveHourPercent?: number | null | undefined;
  readonly weeklyPercent?: number | null | undefined;
  readonly fiveHourResetAt?: number | null | undefined;
  readonly weeklyResetAt?: number | null | undefined;
  readonly atLimit?: boolean | undefined;
  readonly authOk?: boolean | undefined;
  /** A credit-billed login's money left. */
  readonly balance?: ProviderQuotaBalance | undefined;
  /** This month's equivalent cost from transcripts, when no provider endpoint answers. */
  readonly spendUsd?: number | undefined;
};

export function formatQuotaMoney(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency, maximumFractionDigits: 2 }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency}`;
  }
}

/** The spend that was read ("$3.20 this month") wins over the balance ("$12.34 left"): they are different facts. */
export function quotaMoneyText(quota: Pick<Quota, 'balance' | 'spendUsd'> | null | undefined): string | null {
  if (quota?.spendUsd !== undefined) return `${formatQuotaMoney(quota.spendUsd, 'USD')} this month`;
  if (quota?.balance !== undefined) return `${formatQuotaMoney(quota.balance.amount, quota.balance.currency)} left`;
  return null;
}

/** "47m", "3h 10m", "2d"; `null` when no reset was reported. */
export function quotaResetsIn(at: number | null | undefined, now: number): string | null {
  if (at == null || !Number.isFinite(at - now)) return null;
  if (at <= now) return 'now';
  const minutes = Math.round((at - now) / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours < 10 && minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

/** Worth a mention at `minPercent`: a window at or above it, an account at its limit, or one needing sign-in. */
export function quotaReaches(quota: Quota | null | undefined, minPercent: number): boolean {
  if (!quota) return false;
  return (
    quota.authOk === false ||
    quota.atLimit === true ||
    Math.max(quota.fiveHourPercent ?? 0, quota.weeklyPercent ?? 0) >= minPercent
  );
}

/** A list row's chip: only the ONE window running out most (the 5-hour one on a tie), none when both are under the line. */
export function quotaChip(quota: Quota | null | undefined, minPercent: number): Quota | null {
  if (!quota || !quotaReaches(quota, minPercent)) return null;
  const five = quota.fiveHourPercent ?? -1;
  const week = quota.weeklyPercent ?? -1;
  const none = { fiveHourPercent: undefined, fiveHourResetAt: undefined };
  const noWeek = { weeklyPercent: undefined, weeklyResetAt: undefined };
  if (Math.max(five, week) < minPercent) return { ...quota, ...none, ...noWeek };
  return { ...quota, ...(five >= week ? noWeek : none) };
}

const tone = (percent: number): string => (percent >= 90 ? 'text-err' : percent >= 75 ? 'text-warn' : '');

export function QuotaReadout({
  quota,
  className = '',
  showUnknown = false,
  now = browserClock.now().getTime(),
}: {
  readonly quota: Quota | null;
  readonly className?: string;
  /** In a column the em-dash is the honest fill; in a header an absent readout takes no space. */
  readonly showUnknown?: boolean;
  readonly now?: number;
}) {
  const unknown = showUnknown ? (
    <span
      className={cn('mono shrink-0 text-faint', className)}
      title="the fleet reports no usage for this wrapper (API-key accounts have no quota window)"
    >
      quota —
    </span>
  ) : null;
  if (!quota) return unknown;
  if (quota.authOk === false)
    return (
      <span
        className={cn('mono shrink-0 text-warn', className)}
        title="this wrapper is not logged in — the fleet reports no usage. Sign its login in under Settings › Machines › Sign-ins."
      >
        quota auth!
      </span>
    );
  const five = quota.fiveHourPercent;
  const week = quota.weeklyPercent;
  const money = quotaMoneyText(quota);
  if (five == null && week == null && quota.atLimit !== true)
    return money === null ? (
      unknown
    ) : (
      <span className={cn('mono shrink-0 text-muted', className)} title={`account usage: ${money}`}>
        {money}
      </span>
    );
  const window = (label: string, percent: number | null | undefined, resetAt: number | null | undefined) => {
    const resets = quotaResetsIn(resetAt, now);
    return percent == null ? null : `${label} ${percent}% used${resets ? ` · resets in ${resets}` : ''}`;
  };
  const title = [
    window('5-hour window', five, quota.fiveHourResetAt),
    window('weekly window', week, quota.weeklyResetAt),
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
