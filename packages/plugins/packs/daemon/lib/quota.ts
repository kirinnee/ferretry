/**
 * QUOTA HEADROOM (docs/pack-mode.md § Quota): how much of a runtime's login is left, read from the
 * fleet's own usage readings — the same windows the app shows as "5h 2% · wk 46%" — and never fetched
 * here. `fy recommend` and `fy new --auto` use it to spread work so no login runs dry: a candidate whose
 * login is low is moved below one with headroom, the guide's order breaking every tie.
 *
 * A window whose reset time has passed since it was measured counts as fresh, so a login that ran out at
 * noon is offered again once its window resets, without anybody reading its usage again.
 *
 * Pure: a credential and the time in, a value out.
 */
import type { Instant } from '@ferretry/std';
import type {
  PackCredentialFacts,
  PackQuota,
  PackQuotaState,
  PackQuotaWindow,
  PaneLimit,
} from '../../contract/index.ts';

/** Whether a limit still holds at `nowMs`: one with a reset time ends there, one without ends with its ferrets. */
const paneLimitHolds = (limit: PaneLimit, nowMs: number): boolean =>
  limit.retryAt === undefined || limit.retryAt > nowMs;

/**
 * The most a window may have USED, in a reading taken after a limit began, for the reading to count as room. A reading
 * after the limit that still says 98 or 99 % lags behind the harness or is rounded: that is no room, so only 90 % used
 * or less is.
 */
const ROOM_USED_PERCENT_MAX = 90;

/** At or above this share left, a login has plenty; below {@link LOW_LEFT_PERCENT}, it is low. */
const PLENTY_LEFT_PERCENT = 50;
const LOW_LEFT_PERCENT = 20;

const WINDOW_WORDS: Readonly<Record<PackQuotaWindow['label'], string>> = {
  '5h': 'the 5h window',
  week: 'the week',
  month: 'the month',
  key: "the key's limit",
  tools: 'the tool allowance',
};

const SHORT_LABEL: Readonly<Record<PackQuotaWindow['label'], string>> = {
  '5h': '5h',
  week: 'wk',
  month: 'mo',
  key: 'key',
  tools: 'tools',
};

const round = (value: number): number => Math.round(value);

/** `18:00Z` for an instant today, `Oct 23 18:00Z` for another day, in UTC so every reader agrees. */
export function shortInstant(instant: string, now: string | undefined): string {
  const at = new Date(instant);
  if (Number.isNaN(at.getTime())) return instant;
  const time = at.toISOString().slice(11, 16);
  const sameDay = now !== undefined && now.slice(0, 10) === at.toISOString().slice(0, 10);
  if (sameDay) return `${time}Z`;
  const month = at.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
  return `${month} ${String(at.getUTCDate())} ${time}Z`;
}

/** One window, with its reset judged against `now`. */
function windowOf(
  label: PackQuotaWindow['label'],
  usedPercent: number | undefined,
  resetsAt: string | undefined,
  now: string | undefined,
): PackQuotaWindow {
  const reset =
    resetsAt !== undefined && now !== undefined && Date.parse(resetsAt) <= Date.parse(now) && usedPercent !== undefined;
  if (reset) return { label, usedPercent: 0, leftPercent: 100, reset: true };
  return {
    label,
    ...(usedPercent === undefined
      ? {}
      : { usedPercent: round(usedPercent), leftPercent: Math.max(0, 100 - round(usedPercent)) }),
    ...(resetsAt === undefined ? {} : { resetsAt: resetsAt as Instant }),
  };
}

/** A window as the credential reported it, before any reset is judged. */
interface ReportedWindow {
  readonly label: PackQuotaWindow['label'];
  readonly usedPercent: number | undefined;
  readonly resetsAt: string | undefined;
}

/** Every window a credential's usage reports, the 5h and weekly first, each label once, as reported. */
function reportedWindowsOf(credential: PackCredentialFacts): readonly ReportedWindow[] {
  const usage = credential.usage;
  const windows: ReportedWindow[] = [];
  const seen = new Set<string>();
  const add = (window: ReportedWindow): void => {
    if (seen.has(window.label) || (window.usedPercent === undefined && window.resetsAt === undefined)) return;
    seen.add(window.label);
    windows.push(window);
  };
  add({ label: '5h', usedPercent: usage.fiveHour.usedPercent, resetsAt: usage.fiveHour.resetsAt });
  add({ label: 'week', usedPercent: usage.weekly.usedPercent, resetsAt: usage.weekly.resetsAt });
  for (const window of usage.provider?.windows ?? [])
    add({ label: window.label, usedPercent: window.usedPercent, resetsAt: window.resetsAt });
  return windows;
}

/** Every window a credential's usage reports, the 5h and weekly first, each label once. */
function windowsOf(credential: PackCredentialFacts, now: string | undefined): readonly PackQuotaWindow[] {
  return reportedWindowsOf(credential).map(window =>
    windowOf(window.label, window.usedPercent, window.resetsAt, now),
  );
}

/**
 * Whether a limit that has NO time and is not a spend limit gives way: Claude states no reset time, so a ferret that
 * sits at the limit after the reset, without going on, would keep the whole login "exhausted". It gives way only on
 * evidence the login has room, and EVERY whole-login window must show it, each either
 *  - RESET since the limit began (its reset time lies after `since` and has passed), or
 *  - at {@link ROOM_USED_PERCENT_MAX} used or less in a reading taken AFTER the limit began.
 * A reading taken before the limit never shows room (the login may have run out after it), no reading holds the limit,
 * and so does a limit whose start is unknown (a row of Usage's feed) or that is a spend limit or has a time.
 */
function limitGivesWay(limit: PaneLimit, credential: PackCredentialFacts, nowMs: number): boolean {
  if (limit.retryAt !== undefined || limit.spend || limit.since === undefined) return false;
  const since = limit.since;
  const readAt = Date.parse(credential.usage.at ?? credential.usage.provider?.at ?? '');
  const readAfter = readAt > since;
  const windows = reportedWindowsOf(credential);
  return (
    windows.length > 0 &&
    windows.every(window => {
      const resetAt = window.resetsAt === undefined ? Number.NaN : Date.parse(window.resetsAt);
      if (resetAt > since && resetAt <= nowMs) return true;
      return readAfter && window.usedPercent !== undefined && window.usedPercent <= ROOM_USED_PERCENT_MAX;
    })
  );
}

const stateOf = (left: number): PackQuotaState =>
  left <= 0 ? 'exhausted' : left < LOW_LEFT_PERCENT ? 'low' : left < PLENTY_LEFT_PERCENT ? 'some' : 'plenty';

/**
 * A credential's headroom now. No credential, or nothing measured: `unknown`, never full or empty.
 *
 * `limit` is what a ferret's pane proved about the login ("You've hit your org's monthly spend limit"):
 * the login is exhausted until the time the harness gave, whatever its windows last measured — except a limit with no
 * time that is not a spend limit, which gives way once the login's windows show room after it began
 * ({@link limitGivesWay}).
 */
export function quotaOf(
  credential: PackCredentialFacts | undefined,
  now: string | undefined,
  limit?: PaneLimit,
): PackQuota {
  if (credential === undefined) return { state: 'unknown', windows: [], summary: 'not measured' };
  if (
    limit !== undefined &&
    (now === undefined ||
      (paneLimitHolds(limit, Date.parse(now)) && !limitGivesWay(limit, credential, Date.parse(now))))
  ) {
    const until = limit.retryAt === undefined ? undefined : new Date(limit.retryAt).toISOString();
    const what = limit.spend ? 'its spend limit' : 'its usage limit';
    return {
      state: 'exhausted',
      windows: windowsOf(credential, now),
      summary: until === undefined ? `hit ${what}` : `hit ${what} until ${shortInstant(until, now)}`,
    };
  }
  const windows = windowsOf(credential, now);
  const measured = windows.filter(
    (window): window is PackQuotaWindow & { leftPercent: number } => window.leftPercent !== undefined,
  );
  const tightest = measured.toSorted((left, right) => left.leftPercent - right.leftPercent)[0];
  const measuredAt = credential.usage.at ?? credential.usage.provider?.at;
  const base = { windows, ...(measuredAt === undefined ? {} : { measuredAt: measuredAt as Instant }) };
  // The provider's own "no more work" holds until a window it reported has reset since.
  const providerSaysNo =
    credential.usage.provider?.exhausted === true && !windows.some(window => window.reset === true);
  const words = measured.map(window => `${SHORT_LABEL[window.label]} ${String(window.usedPercent ?? 0)}%`).join(' · ');
  if (providerSaysNo || (tightest !== undefined && tightest.leftPercent <= 0)) {
    const full = windows.filter(window => window.leftPercent === 0 && window.resetsAt !== undefined);
    const until = full.map(window => window.resetsAt as string).toSorted()[0];
    return {
      ...base,
      state: 'exhausted',
      ...(tightest === undefined ? {} : { leftPercent: tightest.leftPercent, tightest: tightest.label }),
      summary: until === undefined ? 'out of quota' : `out of quota until ${shortInstant(until, now)}`,
    };
  }
  if (tightest === undefined) return { ...base, state: 'unknown', summary: 'not measured' };
  return {
    ...base,
    state: stateOf(tightest.leftPercent),
    leftPercent: tightest.leftPercent,
    tightest: tightest.label,
    summary: words,
  };
}

/** How far a band sits from the top when candidates are re-ranked; `unknown` is not held against anyone. */
export const QUOTA_RANK: Readonly<Record<PackQuotaState, number>> = {
  plenty: 0,
  unknown: 0,
  some: 1,
  low: 2,
  exhausted: 3,
};

/** Why a candidate was moved down, in words: its tightest window ("91% of the week used"). */
export function quotaReason(runtime: string, quota: PackQuota, now?: string): string {
  const window = quota.windows.find(candidate => candidate.label === quota.tightest);
  if (window === undefined || window.usedPercent === undefined) return `${runtime}, ${quota.summary}`;
  const reset = window.resetsAt === undefined ? '' : `, resets ${shortInstant(window.resetsAt, now)}`;
  return `${runtime}, ${String(window.usedPercent)}% of ${WINDOW_WORDS[window.label]} used${reset}`;
}
