import { type QuotaMeaning, quotaWords, usageReadAgo } from '@ferretry/plugin-logins/contract';
import { type RingSpec, RingsGroup, useComposerRings } from '@ferretry/app';
import { quotaNow } from '../../contract/index.ts';
import type { ResolvedQuota } from '../lib/usage.ts';
import { quotaMoneyText } from './quota-readout.tsx';

/** The fields a quota readout needs; a resolved feed row and a session's own reading both carry them. */
type Quota = Pick<
  ResolvedQuota,
  | 'fiveHourPercent'
  | 'weeklyPercent'
  | 'fiveHourResetAt'
  | 'weeklyResetAt'
  | 'readAt'
  | 'atLimit'
  | 'retryAt'
  | 'authOk'
  | 'balance'
  | 'spendUsd'
>;

/** Display form for one known quota window. */
export const composerQuotaPercent = (value: number): string => `${Math.max(0, Math.min(100, Math.round(value)))}%`;

/** A window's value only when the daemon actually reported a finite number for it. */
const known = (value: number | undefined): value is number => value !== undefined && Number.isFinite(value);

/** One window for a screen reader: its percent, that it has refilled and nobody read it since, or unknown. */
const spokenWindow = (meaning: QuotaMeaning | undefined, percent: number | undefined, now: number): string =>
  meaning?.kind === 'refilled'
    ? quotaWords(meaning, now)
    : known(percent)
      ? `${composerQuotaPercent(percent)} used`
      : 'unknown';

export const composerQuotaSpoken = (quota: Quota | null | undefined, now: number): string => {
  if (quota?.authOk === false)
    return 'Usage is not known: this ferret’s login needs you. Open it under Settings › Machines › Logins.';
  const read = quota == null ? undefined : quotaNow(quota, now);
  const five = quota?.fiveHourPercent;
  const week = quota?.weeklyPercent;
  const limit = read?.atLimit === true ? ' Account is at limit; work is blocked until the window resets.' : '';
  const money = quotaMoneyText(quota);
  if (!known(five) && !known(week) && money !== null) return `Account usage: ${money}.${limit}`;
  if (!known(five) && !known(week)) return `Usage not available for this login.${limit}`;
  return `Account usage: 5-hour window ${spokenWindow(read?.fiveHour, five, now)}; weekly window ${spokenWindow(read?.weekly, week, now)}.${limit}`;
};

/** When a window is free again, in words a person reads: `free in 2 h 10 min`; unknown stays unknown. */
export const ringFreeWords = (resetAt: number | null | undefined, now: number): string | undefined => {
  if (resetAt === undefined || resetAt === null || !Number.isFinite(resetAt)) return undefined;
  const minutes = Math.max(0, Math.round((resetAt - now) / 60_000));
  if (minutes < 1) return 'free now';
  if (minutes < 60) return `free in ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `free in ${hours} h${minutes % 60 === 0 ? '' : ` ${minutes % 60} min`}`;
  return `free in ${Math.round(hours / 24)} days`;
};

export interface ComposerQuotaProps {
  /** Account use supplied by this session's paired daemon; it is never global. `null` is unknown. */
  readonly quota?: Quota | null;
  /** The feed's FIRST read has not answered yet: empty rings and no words (the words would be a claim nobody has checked). */
  readonly pending?: boolean;
  /** The login's name, for the one quiet line of the sheet. */
  readonly login?: string | undefined;
  readonly now?: number;
}

/**
 * THE RINGS of the composer's row: `5h 3%`, `1w 68%`, and context only while a live number for it exists (`RingsGroup` draws them and the one sheet).
 *
 * The two windows come from the quota the usage store resolved, the very numbers Settings and Logins show: this
 * reads nothing. A window with no number, beside one that has, is an EMPTY ring and the word "unknown", never 0; with no
 * number at all neither window is drawn. A login that needs the person says so in the row. The context ring is the composer's (`useComposerRings`); this claims its place so the
 * composer's own is not drawn twice.
 */
export function ComposerQuota({ quota, pending = false, login, now = Date.now() }: ComposerQuotaProps) {
  const { context, onOpenContext } = useComposerRings();
  const authFailed = quota?.authOk === false;
  const read = quota == null || authFailed ? undefined : quotaNow(quota, now);
  const atLimit = read?.atLimit === true;
  // A window that has refilled since it was read has no number: its ring is empty and its words say so.
  const five = read?.fiveHour.kind === 'live' ? quota?.fiveHourPercent : undefined;
  const week = read?.weekly.kind === 'live' ? quota?.weeklyPercent : undefined;
  const refilled = read?.fiveHour.kind === 'refilled' || read?.weekly.kind === 'refilled';
  const freeWords = (meaning: QuotaMeaning | undefined, resetAt: number | undefined): string | undefined =>
    meaning?.kind === 'refilled' ? quotaWords(meaning, now) : ringFreeWords(resetAt, now);
  const money = quotaMoneyText(quota);
  const spoken = composerQuotaSpoken(quota, now);
  // Nothing read yet is not a reason to wait: the two windows stand there EMPTY at once, so the row never moves.
  const windows: RingSpec[] = [
    {
      key: '5h',
      word: '5h',
      short: '5h',
      percent: known(five) ? five : undefined,
      free: freeWords(read?.fiveHour, quota?.fiveHourResetAt),
    },
    {
      key: 'week',
      word: '1w',
      short: '1w',
      percent: known(week) ? week : undefined,
      free: freeWords(read?.weekly, quota?.weeklyResetAt),
    },
  ];
  const nothingKnown = !authFailed && !atLimit && !refilled && money === null && !known(five) && !known(week);
  // O9-17: silence cannot be told from a broken readout. Said in words once a read has answered; credit money stays in the row.
  const quiet = authFailed
    ? undefined
    : nothingKnown
      ? pending
        ? undefined
        : 'no usage data'
      : !known(five) && !known(week) && !atLimit
        ? (money ?? undefined)
        : undefined;
  const alert = authFailed ? 'login needs you' : atLimit ? 'at limit' : undefined;
  const age = usageReadAgo(quota?.readAt, now);
  const note = [login, money, age].filter((part): part is string => part !== undefined && part !== null).join(' · ');
  // NO USAGE DATA AT ALL (nothing read yet, or a login that reports none): the two windows are not drawn, never two empty rings. The row is the
  // context ring alone (when it has a live number) and, on a computer once a read has answered, the words "no usage data".
  const shown = nothingKnown ? [] : windows;
  const all = context === undefined ? shown : [...shown, context];
  return (
    <span
      className="fy-composer-quota"
      data-quota={authFailed ? 'auth' : known(five) || known(week) ? 'known' : 'none'}
      title={spoken}
    >
      <span className="sr-only">{spoken}</span>
      <RingsGroup
        alert={alert}
        note={note === '' ? undefined : note}
        onOpenContext={onOpenContext}
        quiet={quiet}
        rings={all}
      />
    </span>
  );
}
