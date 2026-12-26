import { type RingSpec, RingsGroup, useComposerRings } from '@ferretry/app';
import type { ResolvedQuota } from '../lib/usage.ts';
import { quotaMoneyText } from './quota-readout.tsx';

/** The fields a quota readout needs; a resolved feed row and a session's own reading both carry them. */
type Quota = Pick<
  ResolvedQuota,
  | 'fiveHourPercent'
  | 'weeklyPercent'
  | 'fiveHourResetAt'
  | 'weeklyResetAt'
  | 'atLimit'
  | 'authOk'
  | 'balance'
  | 'spendUsd'
>;

/** Display form for one known quota window. */
export const composerQuotaPercent = (value: number): string => `${Math.max(0, Math.min(100, Math.round(value)))}%`;

/** A window's value only when the daemon actually reported a finite number for it. */
const known = (value: number | undefined): value is number => value !== undefined && Number.isFinite(value);

export const composerQuotaSpoken = (quota?: Quota | null): string => {
  if (quota?.authOk === false)
    return 'Usage is not known: this ferret’s login needs you. Open it under Settings › Machines › Logins.';
  const five = quota?.fiveHourPercent;
  const week = quota?.weeklyPercent;
  const limit = quota?.atLimit === true ? ' Account is at limit; work is blocked until the window resets.' : '';
  const money = quotaMoneyText(quota);
  if (!known(five) && !known(week) && money !== null) return `Account usage: ${money}.${limit}`;
  if (!known(five) && !known(week)) return `Usage not available for this login.${limit}`;
  const fiveCopy = known(five) ? `${composerQuotaPercent(five)} used` : 'unknown';
  const weekCopy = known(week) ? `${composerQuotaPercent(week)} used` : 'unknown';
  return `Account usage: 5-hour window ${fiveCopy}; weekly window ${weekCopy}.${limit}`;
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

/** "read 2 min ago": the age of the reading the numbers come from. */
export const ringAgeWords = (readAt: string | number | undefined, now: number): string | undefined => {
  if (readAt === undefined) return undefined;
  const at = typeof readAt === 'number' ? readAt : Date.parse(readAt);
  if (!Number.isFinite(at)) return undefined;
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 1) return 'read just now';
  if (minutes < 60) return `read ${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `read ${hours} h ago` : `read ${Math.round(hours / 24)} days ago`;
};

export interface ComposerQuotaProps {
  /** Account use supplied by this session's paired daemon; it is never global. `null` is unknown. */
  readonly quota?: Quota | null;
  /** The feed's FIRST read has not answered yet: empty rings and no words (the words would be a claim nobody has checked). */
  readonly pending?: boolean;
  /** The login's name, for the one quiet line of the sheet. */
  readonly login?: string | undefined;
  /** When the feed was read (an instant), for the age on that line. */
  readonly readAt?: string | number | undefined;
  readonly now?: number;
}

/**
 * THE THREE RINGS of the composer's row: 5 hours, week, context (`RingsGroup` draws them and the one sheet).
 *
 * The two windows come from the quota the usage store resolved, the very numbers Settings and Logins show: this
 * reads nothing. A window with no number is an EMPTY ring and the word "unknown", never 0. A login that needs the
 * person says so in the row. The context ring is the composer's (`useComposerRings`); this claims its place so the
 * composer's own is not drawn twice.
 */
export function ComposerQuota({ quota, pending = false, login, readAt, now = Date.now() }: ComposerQuotaProps) {
  const { context, onOpenContext } = useComposerRings();
  const authFailed = quota?.authOk === false;
  const five = authFailed ? undefined : quota?.fiveHourPercent;
  const week = authFailed ? undefined : quota?.weeklyPercent;
  const money = quotaMoneyText(quota);
  const spoken = composerQuotaSpoken(quota);
  // Nothing read yet is not a reason to wait: the two windows stand there EMPTY at once, so the row never moves.
  const windows: RingSpec[] = [
    {
      key: '5h',
      word: '5 h',
      short: '5h',
      percent: known(five) ? five : undefined,
      free: ringFreeWords(quota?.fiveHourResetAt, now),
    },
    {
      key: 'week',
      word: 'week',
      short: 'wk',
      percent: known(week) ? week : undefined,
      free: ringFreeWords(quota?.weeklyResetAt, now),
    },
  ];
  const nothingKnown = !authFailed && quota?.atLimit !== true && money === null && !known(five) && !known(week);
  // O9-17: silence cannot be told from a broken readout. Said in words once a read has answered; credit money stays in the row.
  const quiet = authFailed
    ? undefined
    : nothingKnown
      ? pending
        ? undefined
        : 'no usage data'
      : !known(five) && !known(week) && quota?.atLimit !== true
        ? (money ?? undefined)
        : undefined;
  const alert = authFailed ? 'login needs you' : quota?.atLimit === true ? 'at limit' : undefined;
  const age = ringAgeWords(readAt, now);
  const note = [login, money, age].filter((part): part is string => part !== undefined && part !== null).join(' · ');
  const all = context === undefined ? windows : [...windows, context];
  return (
    <span
      className="fy-composer-quota"
      data-quota={authFailed ? 'auth' : known(five) || known(week) ? 'known' : 'none'}
      title={spoken}
    >
      <span className="sr-only">{spoken}</span>
      <RingsGroup alert={alert} note={note === '' ? undefined : note} onOpenContext={onOpenContext} rings={all} />
    </span>
  );
}
