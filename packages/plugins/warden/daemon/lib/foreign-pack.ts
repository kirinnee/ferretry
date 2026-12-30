/**
 * What the Move reads of the runtimes and their logins: the quota reading and the readiness refusal, copied from
 * today's `pack/quota.ts` and `pack/recommend.ts` (Packs owns them; Move is their second reader, and the two cannot
 * drift apart unnoticed). The fleet shapes are the smallest structural ones these functions touch.
 */
import type { RecordedFamily } from '@ferretry/core-ferrets/contract';
import { zonedWords } from '@ferretry/std';
import { DEFAULT_WARDEN_STALE_AFTER_MS } from '../../contract/wire.ts';
import { type PaneLimit, paneLimitHolds } from './foreign-pane-limit.ts';

export type PackQuotaState = 'plenty' | 'some' | 'low' | 'exhausted' | 'unknown';
interface PackQuotaWindow {
  readonly label: '5h' | 'week' | 'month' | 'key' | 'tools';
  readonly usedPercent?: number;
  readonly leftPercent?: number;
  readonly resetsAt?: string;
  readonly reset?: true;
}
export interface PackQuota {
  readonly state: PackQuotaState;
  readonly windows: readonly PackQuotaWindow[];
  readonly leftPercent?: number;
  readonly tightest?: PackQuotaWindow['label'];
  readonly measuredAt?: string;
  /**
   * Set on an unknown reading that is not fresh: the most the login can have left (a window's share used only goes up until
   * its reset). A ceiling to refuse against, never a number to rank or show as measured.
   */
  readonly atMostLeftPercent?: number;
  readonly summary: string;
}
interface UsageWindow {
  readonly usedPercent?: number | undefined;
  readonly resetsAt?: string | undefined;
}
/** A login that ended: the sign-in counter it ended at, why and since when (Logins' `LoginEndedSchema`). */
interface LoginEndedFact {
  readonly signIn: number;
  readonly reason: string;
  readonly since: string;
}

export interface FleetCredentialView {
  readonly id: string;
  readonly harness?: string;
  readonly store?: string;
  /** The provider the login declares it is; absent for a login that says nothing. */
  readonly provider?: 'anthropic' | 'openai' | undefined;
  /** Set while the login is ended. A level, re-stated by every read while it holds. */
  readonly ended?: LoginEndedFact | undefined;
  /** The sign-in counter: goes up on every sign-in, and when a read finds the login alive after being dead. */
  readonly signInCounter?: number | undefined;
  /**
   * This login is allowed for automatic moves NOW: nobody took it out, its file is in effect, and where nobody answered for it the hour after the notice
   * is over. Absent: it is not. The Warden moves a ferret between two logins by itself only when both carry it.
   */
  readonly allowAutoMove?: true | undefined;
  /** The owner wrote the yes out. Two such logins may swap ferrets also when they go to different addresses. */
  readonly moveSaid?: true | undefined;
  /** Allowed, but nobody answered for it and the hour after the notice is not over: the Warden asks until then. */
  readonly movesLater?: true | undefined;
  /** The `address` it goes to in place of its maker, wherever its file names it. `unknown`: Logins did not say, so it is the same place as none. */
  readonly goesTo?: { readonly address?: string | undefined; readonly unknown?: true | undefined } | undefined;
  /**
   * When this sign-in is expected to end (an ISO instant), when Logins knows. A login within 3 days of it is not a place
   * to spread ferrets onto. Declared GAP: a token login's `tokenIssuedAt` is in its login FILE but not on the row `logins.list()` returns, so
   * the Warden cannot derive `tokenIssuedAt + 365 d` without reaching into Logins; today it is always absent (read, not measured).
   */
  readonly expectedEndAt?: string | undefined;
  readonly status: { readonly word?: string };
  readonly usage: {
    readonly at?: string;
    readonly fiveHour: UsageWindow;
    readonly weekly: UsageWindow;
    readonly provider?: {
      readonly at?: string;
      readonly exhausted?: boolean;
      readonly windows?: readonly (UsageWindow & { readonly label: PackQuotaWindow['label'] })[];
    };
  };
  readonly environment?: { readonly missingSecrets?: readonly string[] };
  readonly budget?: {
    readonly level: string;
    /** The zone the budget's days are counted in (the end is worded in it, named). */
    readonly timeZone?: string;
    readonly weekly?: BudgetPeriod;
    readonly daily?: BudgetPeriod;
    readonly partial?: true;
    readonly unpriced?: number;
  };
}
interface BudgetPeriod {
  readonly level: string;
  readonly hard?: number;
  readonly trigger?: number;
  readonly spentUsd: number;
  readonly resetsAt: string;
}
export interface FleetRuntimeView {
  readonly name: string;
  readonly wrapper: string;
  readonly harness: RecordedFamily;
  readonly credential: { readonly id: string; readonly status?: string; readonly store?: string };
  readonly disabled?: unknown;
  readonly launch: { readonly available: boolean; readonly reason?: string };
  readonly models?: {
    readonly choices: readonly {
      readonly id: string;
      readonly available: boolean;
      readonly efforts?: readonly string[];
    }[];
    readonly catalog: { readonly id: string; readonly customIds: boolean };
  };
  readonly modelSet: {
    readonly source: string;
    readonly models?: readonly {
      readonly id: string;
      readonly available: boolean;
      readonly efforts?: readonly string[];
    }[];
  };
}
export interface FleetMachineTool {
  readonly harness: string;
  readonly label: string;
  readonly installed: boolean;
}
export interface PackRefusal {
  readonly code: string;
  readonly message: string;
  readonly remedy?: string;
}

const PLENTY_LEFT_PERCENT = 50;
const LOW_LEFT_PERCENT = 20;

const SHORT_LABEL: Readonly<Record<PackQuotaWindow['label'], string>> = {
  '5h': '5h',
  week: 'wk',
  month: 'mo',
  key: 'key',
  tools: 'tools',
};

const round = (value: number): number => Math.round(value);

/** `18:00Z` for an instant today, `Oct 23 18:00Z` for another day, in UTC so every reader agrees. */
function shortInstant(instant: string, now: string | undefined): string {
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
    ...(resetsAt === undefined ? {} : { resetsAt }),
  };
}

/** A window as the credential reported it, before any reset is judged. */
interface ReportedWindow {
  readonly label: PackQuotaWindow['label'];
  readonly usedPercent: number | undefined;
  readonly resetsAt: string | undefined;
}

/** Every window a credential's usage reports, the 5h and weekly first, each label once, as reported. */
function reportedWindowsOf(credential: FleetCredentialView): readonly ReportedWindow[] {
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
function windowsOf(credential: FleetCredentialView, now: string | undefined): readonly PackQuotaWindow[] {
  return reportedWindowsOf(credential).map(window => windowOf(window.label, window.usedPercent, window.resetsAt, now));
}

/**
 * The most a window may have USED, in a reading taken after a limit began, for the reading to count as room: one after the
 * limit that still says 98 or 99 % lags behind the harness or is rounded, so only 90 % used or less is room.
 */
const ROOM_USED_PERCENT_MAX = 90;

/**
 * Whether a limit with NO time that is not a spend limit gives way (Packs' `quota.ts` holds the same rule): Claude states
 * no reset time, so a ferret sitting at the limit after the reset would keep the whole login "exhausted". EVERY
 * whole-login window must either have RESET since the limit began (its reset time lies after `since` and has passed) or
 * stand at {@link ROOM_USED_PERCENT_MAX} used or less in a reading taken AFTER it began. No reading, a reading from before
 * the limit, a limit of unknown start, a spend limit and one with a time all hold.
 */
function limitGivesWay(limit: PaneLimit, credential: FleetCredentialView, nowMs: number): boolean {
  if (limit.retryAt !== undefined || limit.spend || limit.since === undefined) return false;
  const since = limit.since;
  const readAfter = Date.parse(credential.usage.at ?? credential.usage.provider?.at ?? '') > since;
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

/** "3 min ago", "2 h ago", "4 d ago": how long since a reading, in the words an unknown one is told with. */
export function agoWords(ageMs: number): string {
  const minutes = Math.max(1, Math.round(ageMs / 60_000));
  if (minutes < 120) return `${String(minutes)} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${String(hours)} h ago` : `${String(Math.round(hours / 24))} d ago`;
}

/** A reading stamped further ahead of now than this is a clock that stepped back, not a fresh reading. */
const FUTURE_SLACK_MS = 5_000;

/**
 * How a reading's age stands: FRESH (a number to decide on) or the words it goes unmeasured with. A reading with no
 * stamp, a missing or unparseable clock, one older than `staleAfterMs` or one stamped in the future is not fresh.
 */
function ageOf(stamp: string | undefined, now: string | undefined, staleAfterMs: number): string | undefined {
  const readAt = stamp === undefined ? Number.NaN : Date.parse(stamp);
  const nowMs = now === undefined ? Number.NaN : Date.parse(now);
  if (Number.isNaN(readAt) || Number.isNaN(nowMs)) return 'never read';
  if (readAt > nowMs + FUTURE_SLACK_MS) return 'read in the future';
  return nowMs - readAt > staleAfterMs ? `last read ${agoWords(nowMs - readAt)}` : undefined;
}

/**
 * A credential's headroom now. No credential, nothing measured, or a reading that is not fresh (older than `staleAfterMs`,
 * 30 s unless the owner changed it, of no known age, or stamped in the future) says `unknown` — never full, never empty.
 *
 * A reading that is not fresh can only LOSE room, never gain it: inside a window the share used only goes UP until its
 * reset, so an old reading is a ceiling on what the login has, never proof of room. So a window the old reading had
 * full, whose reset is still ahead, stays `exhausted` ("out of quota until 14:00Z (last read 4 min ago)"), and so does a
 * provider that said "no more work" with no reset since. Anything else is `unknown` with no windows and no number in its
 * summary ("unknown (last read 4 min ago)") — but with the most it could have left (`atMostLeftPercent`), which a floor
 * such as `autoMove.minHeadroomPercent` is still held against.
 *
 * `limit` is what a session's pane proved about the login ("You've hit your org's monthly spend limit"):
 * the login is exhausted until the time the harness gave, whatever its windows last measured, and however old.
 */
export function quotaOf(
  credential: FleetCredentialView | undefined,
  now: string | undefined,
  limit?: PaneLimit,
  staleAfterMs: number = DEFAULT_WARDEN_STALE_AFTER_MS,
): PackQuota {
  if (credential === undefined) return { state: 'unknown', windows: [], summary: 'unknown (never read)' };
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
  const measuredAt = credential.usage.at ?? credential.usage.provider?.at;
  const notFresh = ageOf(measuredAt, now, staleAfterMs);
  const windows = windowsOf(credential, now);
  const measured = windows.filter(
    (window): window is PackQuotaWindow & { leftPercent: number } => window.leftPercent !== undefined,
  );
  const tightest = measured.toSorted((left, right) => left.leftPercent - right.leftPercent)[0];
  const base = { windows, ...(measuredAt === undefined ? {} : { measuredAt }) };
  // The provider's own "no more work" holds until a window it reported has reset since.
  const providerSaysNo =
    credential.usage.provider?.exhausted === true && !windows.some(window => window.reset === true);
  const words = measured.map(window => `${SHORT_LABEL[window.label]} ${String(window.usedPercent ?? 0)}%`).join(' · ');
  if (providerSaysNo || (tightest !== undefined && tightest.leftPercent <= 0)) {
    const full = windows.filter(window => window.leftPercent === 0 && window.resetsAt !== undefined);
    const until = full.map(window => window.resetsAt as string).toSorted()[0];
    const said = until === undefined ? 'out of quota' : `out of quota until ${shortInstant(until, now)}`;
    return {
      ...base,
      state: 'exhausted',
      ...(tightest === undefined ? {} : { leftPercent: tightest.leftPercent, tightest: tightest.label }),
      summary: notFresh === undefined ? said : `${said} (${notFresh})`,
    };
  }
  if (notFresh !== undefined)
    return {
      state: 'unknown',
      windows: [],
      ...(measuredAt === undefined ? {} : { measuredAt }),
      ...(tightest === undefined ? {} : { atMostLeftPercent: tightest.leftPercent }),
      summary: `unknown (${notFresh})`,
    };
  if (tightest === undefined) return { ...base, state: 'unknown', summary: 'unknown (nothing measured)' };
  return {
    ...base,
    state: stateOf(tightest.leftPercent),
    leftPercent: tightest.leftPercent,
    tightest: tightest.label,
    summary: words,
  };
}

/**
 * How far a band sits from the top when candidates are re-ranked. `unknown` is last: a login with no fresh number is
 * never ranked as if it had room, and never as if it had none.
 */
export const QUOTA_RANK: Readonly<Record<PackQuotaState, number>> = {
  plenty: 0,
  some: 1,
  low: 2,
  exhausted: 3,
  unknown: 4,
};

const usdWords = (amount: number): string => `$${amount.toFixed(2)}`;
export interface PackFleetFacts {
  readonly runtimes: readonly FleetRuntimeView[];
  readonly credentials: readonly FleetCredentialView[];
  readonly tools: readonly FleetMachineTool[];
  /**
   * Why a start would refuse to launch a runtime, by its wrapper name — the start's OWN resolution of
   * the published launcher, so "ready" here is a runtime `fy new` can actually launch. Absent: launchable.
   */
  readonly unlaunchable: Readonly<Record<string, string>>;
  /**
   * The logins whose sessions' panes say they are out of quota, by credential id. Absent: none are. Read
   * from the panes because a spend limit is something only the pane announces.
   */
  readonly paneLimits?: ReadonlyMap<string, PaneLimit>;
  /**
   * Now: a quota window whose reset time has passed counts as fresh, and a usage reading's age is judged against it.
   * Absent: no reset is assumed and no reading can be proved fresh, so every reading is unknown.
   */
  readonly now?: string;
  /** From when (epoch milliseconds) logins nobody answered for may be moved to and from. Absent: not known yet. */
  readonly movesFrom?: number;
  /** How old a usage reading may be and still be a number ({@link quotaOf}); absent: 30 s (`staleAfterMs` in `warden.yaml`). */
  readonly staleAfterMs?: number;
  /**
   * The zone a device really reported (Usage's `reportedTimeZone`, read from memory): a budget's end is said in it, then in the
   * budget's own zone, then in UTC (named). Absent: Usage is off or no device has reported. The caller passes it in; nothing here reads a port.
   */
  readonly reportedZone: string | undefined;
}

const refusal = (code: PackRefusal['code'], message: string, remedy?: string): PackRefusal => ({
  code,
  message,
  ...(remedy === undefined ? {} : { remedy }),
});

/** The quota headroom of a runtime's login now. */
/**
 * Why `runtime` cannot start a ferret on `model` now, or `undefined` when it can. Checked in the order
 * a person would fix them: the runtime, its CLI, its login, its quota, then the model.
 */
export function runtimeRefusal(
  runtime: FleetRuntimeView,
  model: string | undefined,
  facts: PackFleetFacts,
): PackRefusal | undefined {
  const name = runtime.name;
  const tool = facts.tools.find(candidate => candidate.harness === runtime.harness);
  if (tool !== undefined && !tool.installed)
    return refusal(
      'cli_missing',
      `${tool.label} is not installed on this machine, so ${name} cannot start.`,
      `Install ${tool.label}, or pick another runtime.`,
    );
  const budget = overBudget(
    facts.credentials.find(candidate => candidate.id === runtime.credential.id),
    facts.reportedZone,
  );
  if (budget !== undefined)
    return refusal(
      'over_budget',
      `${name}'s login (${runtime.credential.id}) ${budget}`,
      'Pick another model; this one is back when the budget resets.',
    );
  const unlaunchable = facts.unlaunchable[runtime.wrapper];
  if (unlaunchable !== undefined)
    return refusal('cli_missing', `${name} cannot be launched: ${unlaunchable}`, 'Pick another runtime.');
  if (runtime.disabled !== undefined)
    return refusal(
      'disabled',
      `${name} cannot launch: ${runtime.launch.available ? 'it is disabled' : runtime.launch.reason}.`,
      'Pick another model.',
    );
  const credential = facts.credentials.find(candidate => candidate.id === runtime.credential.id);
  const missing = credential?.environment?.missingSecrets ?? [];
  if (missing.length > 0)
    return refusal(
      'not_logged_in',
      `${name}'s login needs ${missing.join(', ')}, which is not set.`,
      'Pick another model.',
    );
  if ((credential?.status.word ?? runtime.credential.status) === 'needs_sign_in')
    return refusal(
      'not_logged_in',
      `${name}'s login (${runtime.credential.id}) needs signing in.`,
      'Pick another model.',
    );
  if (credential?.ended !== undefined)
    return refusal(
      'not_logged_in',
      `${name}'s login (${runtime.credential.id}) has ended (${credential.ended.reason}) and needs signing in again.`,
      'Pick another model.',
    );
  const quota =
    credential === undefined
      ? undefined
      : quotaOf(credential, facts.now, facts.paneLimits?.get(runtime.credential.id), facts.staleAfterMs);
  if (quota?.state === 'exhausted')
    return refusal(
      'out_of_quota',
      `${name}'s login (${runtime.credential.id}) is ${quota.summary}.`,
      'Pick another model.',
    );
  if (!runtime.launch.available)
    return refusal('not_logged_in', `${name} cannot launch: ${runtime.launch.reason}`, 'Pick another model.');
  if (model !== undefined && !offers(runtime, model))
    return refusal('model_unavailable', `${name} does not offer ${model}.`, '`recommend` lists the runtimes that do.');
  return undefined;
}

/**
 * "spent $41.20 of its $40.00 daily trigger on this machine; back at Sat 12:00 AM PDT" — or
 * `undefined` when the login's budget holds nothing. The worse period speaks; a tie goes to the longer.
 */
function overBudget(credential: FleetCredentialView | undefined, reportedZone: string | undefined): string | undefined {
  const budget = credential?.budget;
  if (budget === undefined || budget.level === 'ok') return undefined;
  const periods = (['weekly', 'daily'] as const).flatMap(period => {
    const view = budget[period];
    return view === undefined || view.level === 'ok' ? [] : [{ period, view }];
  });
  const speaking = periods.find(entry => entry.view.level === budget.level) ?? periods[0];
  if (speaking === undefined) return undefined;
  const { period, view } = speaking;
  const hard = view.level === 'over_hard';
  const limit = (hard ? view.hard : view.trigger) ?? 0;
  // A floor is said as one: the same rule as the budget page's (Logins' `budgetIsFloor`).
  const floor = budget.partial === true || (budget.unpriced ?? 0) > 0;
  return `spent ${floor ? 'at least ' : ''}${usdWords(view.spentUsd)} of its ${usdWords(limit)} ${period} ${hard ? 'hard limit' : 'trigger'} on this machine; back at ${zonedWords(Date.parse(view.resetsAt), reportedZone ?? budget.timeZone ?? 'UTC', period === 'weekly')}`;
}

/** Whether a runtime offers a model, from its catalog when its login reads one, else its model set. */
function offers(runtime: FleetRuntimeView, model: string): boolean {
  if (runtime.models !== undefined)
    return runtime.models.choices.some(choice => choice.id === model) || runtime.models.catalog.customIds;
  return (
    runtime.modelSet.source === 'model-set' &&
    (runtime.modelSet.models ?? []).some(entry => entry.id === model && entry.available)
  );
}
