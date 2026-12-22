import { quotaMoneyText } from './quota-readout.tsx';
import type { Quota } from './quota-readout.tsx';

export const composerQuotaPercent = (value: number): string => `${Math.max(0, Math.min(100, Math.round(value)))}%`;

const known = (value: number | null | undefined): value is number => value != null && Number.isFinite(value);
const tone = (value: number, atLimit: boolean): string =>
  atLimit || value >= 90 ? ' fy-quota-error' : value >= 75 ? ' fy-quota-warning' : '';

export const composerQuotaSpoken = (quota?: Quota | null): string => {
  if (quota?.authOk === false) return 'Account usage unavailable: this wrapper needs logging in.';
  const five = quota?.fiveHourPercent;
  const week = quota?.weeklyPercent;
  const limit = quota?.atLimit === true ? ' Account is at limit; work is blocked until the window resets.' : '';
  const money = quotaMoneyText(quota);
  if (!known(five) && !known(week))
    return money === null ? `Usage not available for this login.${limit}` : `Account usage: ${money}.${limit}`;
  const used = (value: number | null | undefined): string =>
    known(value) ? `${composerQuotaPercent(value)} used` : 'unknown';
  return `Account usage: 5-hour window ${used(five)}; weekly window ${used(week)}.${limit}`;
};

/**
 * The account's quota on the composer's context row. Only what is known is drawn (a dash would read as "nothing used");
 * with nothing to say it says "No usage data", but not while the feed's first read is pending (it flashed before numbers).
 */
export function ComposerQuota({
  quota,
  pending = false,
}: {
  readonly quota?: Quota | null;
  readonly pending?: boolean;
}) {
  const authFailed = quota?.authOk === false;
  const atLimit = !authFailed && quota?.atLimit === true;
  const money = quotaMoneyText(quota);
  const windows = authFailed
    ? []
    : [
        { key: '5h', value: quota?.fiveHourPercent },
        { key: 'wk', value: quota?.weeklyPercent },
      ].filter((entry): entry is { key: string; value: number } => known(entry.value));
  const spoken = composerQuotaSpoken(quota);
  const nothing = !authFailed && !atLimit && money === null && windows.length === 0;
  if (nothing && pending) return null;
  const status = authFailed ? 'auth' : nothing ? 'none' : 'known';
  return (
    <span className="fy-composer-quota" data-quota={status} title={spoken}>
      <span className="sr-only">{spoken}</span>
      {authFailed ? (
        <span aria-hidden="true" className="fy-quota-warning">
          quota auth!
        </span>
      ) : nothing ? (
        <span aria-hidden="true" className="text-faint">
          No usage data
        </span>
      ) : windows.length === 0 ? (
        <span aria-hidden="true" className={atLimit ? 'fy-quota-error' : 'text-faint'}>
          {atLimit ? 'at limit' : money}
        </span>
      ) : (
        <span aria-hidden="true">
          {windows.map((entry, index) => (
            <span key={entry.key}>
              {index === 0 ? null : <span className="fy-quota-divider">·</span>}
              <span className={tone(entry.value, atLimit)}>{`${entry.key} ${composerQuotaPercent(entry.value)}`}</span>
            </span>
          ))}
        </span>
      )}
    </span>
  );
}
