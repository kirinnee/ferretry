/**
 * WHAT IS LEFT, ALL LOGINS TOGETHER: one number per KIND of login, when its next refresh is and how many points that gives back.
 * A pure function of `GET /v1/logins` (the first page's "What is left" and the top of Insights draw the same answer); it reads
 * nothing, stores nothing and asks nobody.
 *
 * The rules (owner, Dec 25: "the unified quota of all my accounts, in %, and when the next refresh is, and how many %"):
 *   - A kind is Claude, ChatGPT (Codex), GLM, MiniMax, or another provider that measures a week under its preset's label. Kinds are
 *     never mixed into one number. A login that is money stays money and is in no kind.
 *   - The number of a kind is the mean of the WEEK's percent left over the logins that COUNT: signed in, switched on, the week
 *     measured and its reset still ahead. A login paused by its own money limit counts, and says so.
 *   - What does not count is NAMED with its reason, never read as 0.
 *   - The points of a refresh are the rounded number after it minus the rounded number before, taken along the list in time order,
 *     so they add up to what the page shows. Two logins that refill within the same minute are one line.
 *   - Every login counts the same, unless EVERY counted login of a kind reports a week `limit` in one `unit`: then the number is
 *     weighed by it. A plan's name is never turned into a size.
 *   - One sign-in counts once: every `store: host` login of one tool is the same sign-in (docs/provider-quotas.md). The same email
 *     is NOT proof of the same quota (two organisations), so nothing merges by email.
 *
 * The clock and the zone are parameters, so a row of a test pins the words.
 */
import { harnessWords } from './harness-words.ts';
import { isResting } from './resting.ts';
import { readAge } from './quota-meaning.ts';
import { chipNames, planOfHarness, type ScreenName, screenNames } from './login-names.ts';
import type { LoginView, ProviderQuotaWindow } from './wire.ts';

/** A login its own money limit holds still counts, and its row says so. */
export const PAUSED_COUNTED = 'Paused by your limit, counted';
/** What a login says that nobody has measured: a calm word, since right after an update every login of the computer's own stands here. */
const NOT_KNOWN_YET = 'not known yet';
/** The line said once under the numbers when no kind is weighed. */
export const QUOTA_TOGETHER_NOTE = 'Every login counts the same. Plan sizes are not known.';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** A reading with no reset time is believed this long, and no longer (a week; the five hours). */
const WEEK_READING_MS = 7 * DAY_MS;
const FIVE_HOUR_READING_MS = 5 * HOUR_MS;

export type LeftOutReason =
  | 'signed-out'
  | 'switched-off'
  | 'not-measured'
  | 'no-week'
  | 'refilled-not-read'
  | 'not-read-recently'
  /** A login of a program that has no way to tell what is left (Antigravity, Kiro, Copilot, OpenCode): said so, never drawn as a bar. */
  | 'does-not-tell';

/** A login of a kind that does not count, and why, in words a person reads after its name. */
export interface LeftOut {
  readonly id: string;
  /** Inside the kind's own block: "bea" (its label), or the full name where it has no label of its own. */
  readonly name: string;
  readonly reason: LeftOutReason;
  readonly words: string;
  /** Only for `signed-out`: what it needs, so a view says 'Sign in' or 'Add key' (a key has nothing to sign in to). */
  readonly needs?: 'sign-in' | 'key';
  /** Only for `refilled-not-read`: when its week filled again, so "back today" can name it. */
  readonly refilledAt?: number;
}

/** A login that counts. */
export interface Counted {
  readonly id: string;
  /** The full name, as the rows say it: "Claude · ember". */
  readonly name: string;
  /** Whole percent of the week left. */
  readonly left: number;
  /** "refills Sun 10:00 AM": when its week is full again, where that is known. */
  readonly resets?: string;
  /** Its own money limit holds it; it counts anyway. */
  readonly paused?: true;
  /** "5 h, refills in 1 h 40 min · week 41% left" (the row's own number is the tighter five hours, so the week it counts is said here): only where the five hours are tighter than the week. */
  readonly fiveHour?: string;
  /** Whole percent of the five hours left, said with `fiveHour`. */
  readonly fiveLeft?: number;
  /** Whole percent of the five hours left whenever they are read and still live: the Status row's own bar (`fiveLeft` is only said where the five hours are the tighter). */
  readonly five?: number;
  /** "week 87% left": a login its limit holds counted by its week, which its row (it says why it is held) does not show. Absent where `fiveHour` already says it. */
  readonly weekWords?: string;
}

/** One coming refresh: the logins that refill within one minute and the points the number gains. */
export interface Refresh {
  readonly at: number;
  /** "Sunday 10:00 AM", with the date past six days. */
  readonly when: string;
  /** "Sun 10:00 AM", for a narrow column. */
  readonly whenShort: string;
  /** Inside the kind's block: labels only ("ember"), the full name where a login has no label of its own. */
  readonly names: readonly string[];
  readonly points: number;
  /** For a screen reader, in full: "Sunday 10:00 AM · Claude · work · room back 17%". */
  readonly words: string;
}

export interface KindTogether {
  readonly id: string;
  /** "Claude", "ChatGPT (Codex)", "GLM", "MiniMax", or a preset's label. */
  readonly label: string;
  /** The big number, whole percent left; absent when no login of the kind counts. */
  readonly percent?: number;
  readonly counted: number;
  /** How many sign-ins of this kind there are; the number stands on `counted` of them. */
  readonly of: number;
  /** Every counted login reported a week limit in one unit, so the number is weighed by plan size. */
  readonly weighed: boolean;
  /**
   * The five hours stop the whole kind NOW: every login that counts has its five hours empty and says when they are back.
   * `until` is the first time one is back ("1:20 PM"); the week is NOT made smaller by it.
   */
  readonly fiveStop?: { readonly until: string; readonly logins: number };
  /** How the number is made, when there is something to say (several logins counted and their plans differ or are not known). */
  readonly how?: HowMade;
  readonly members: readonly Counted[];
  readonly leftOut: readonly LeftOut[];
  /**
   * Why the kind has no number (absent where it has one): `not-known` when AT LEAST ONE login of it is one a check could bring a number
   * for (not measured yet, its week refilled and not read since, not read lately: `CHECKABLE`), so the view says "Not known yet" with
   * the button where a check can reach one, and the row keeps its own reason; `other` when none is (signed out, switched off, no weekly
   * number: no line, the rows say why). A kind with no number never has neither a line nor a row.
   */
  readonly nothing?: 'not-known' | 'other';
  /**
   * The logins a press of "Check now" reads: those of this kind that have no number only because nobody measured (or read) them AND
   * that a check can reach (`checkNow.available`; a key never). Empty where the kind has a number, or where what is missing is not
   * something a check can bring (signed out, switched off, a key).
   */
  readonly checkIds: readonly string[];
  /** Who is missing from the count, in words: "1 signed out", "1 signed out, 1 not known yet". Empty when everyone counts. */
  readonly missing: string;
  /** A login that is the same sign-in as one that counts (every store: host login of one tool): counted once, said here. */
  readonly sameSignIn: readonly { readonly id: string; readonly as: string }[];
  /** The first refresh that gives points back. */
  readonly next?: Refresh;
  /** Every coming refresh in order of time, 0 points included. */
  readonly refreshes: readonly Refresh[];
}

/** A number older than this says its own age on its row, and a check is offered for it. */
export const OLD_NUMBER_MS = 3_600_000;

/** Whether a number read at `at` is old; one whose age nobody knows is not called old. */
const isOldNumber = (at: number | undefined, now: number): boolean => at !== undefined && now - at > OLD_NUMBER_MS;

/** One login on the Status page: one row, however many runtimes use it. */
export interface StatusRow {
  readonly id: string;
  /** The words of a login that never hold an email (`chipNames`): the row's screen name is `screen`. */
  readonly name: string;
  readonly screen: ScreenName;
  /** The kind of plan it belongs to ("Claude", "ChatGPT", "Antigravity"): the tag. */
  readonly kindId: string;
  readonly plan: string;
  /** The size of the plan where the program says it ("Plus"), never made up. */
  readonly size?: string;
  /**
   * What the login is worth in CREDITS (`creditSizeOf` of the plan word the program states, NOT of the name above, which is for people:
   * "Pro 200" is no key). Absent where the plan is not known: that login is apart, never a 0. The ONE place a row gets its size; the bars,
   * Home, Status, the "comes back" line and the totals all read it.
   */
  readonly credits?: number;
  readonly counts: boolean;
  readonly week?: number;
  readonly five?: number;
  /** "fresh again Thu 3:00 PM". */
  readonly resets?: string;
  /** When its week is full again, as an instant: what the credits say comes back and when. Only a login that counts. */
  readonly weekResetsAt?: number;
  /** "fresh again 4:10 PM": when the five hours are full again, where that is known. */
  readonly fiveResets?: string;
  /** Why it does not count, in words ("signed out", "does not tell us"). */
  readonly words?: string;
  readonly reason?: LeftOutReason;
  readonly needs?: 'sign-in' | 'key';
  readonly paused?: true;
  /** "read 3 h ago": only for a login that counts and whose number is older than {@link OLD_NUMBER_MS}. */
  readonly age?: string;
  /** Its key has run out, so nothing but a ferret at work brings a new number ({@link isResting}): no check is offered for it. */
  readonly resting?: true;
  /** How many runtimes use it ("used by 3"): said on a press, never a row of its own. */
  readonly usedBy: number;
}

/** The one total: the mean of the week over every login that counts, each the same, whatever its plan. */
export interface TotalTogether {
  /** Whole percent left; absent when no login counts. */
  readonly percent?: number;
  readonly counted: number;
  /** Sign-ins on this computer: a sign-in shared by several runtimes counts once. */
  readonly of: number;
  /** Who is not in the number, by reason: "1 signed out, 2 do not tell us". Empty when everyone counts. */
  readonly missing: string;
  /** The first coming refresh that gives points back, over every login. */
  readonly next?: {
    readonly at: number;
    /** "4:10 PM" today, else "Sun 4:10 PM". */
    readonly when: string;
    readonly points: number;
    /** How many logins refill then. */
    readonly logins: number;
    /** The number after it: the total's percent plus `points`, made here and never in the drawing. */
    readonly after: number;
  };
  /** Weeks that filled again today and are not read since: how many logins, and what the number gains once they are. */
  readonly back?: { readonly logins: number; readonly points: number };
  /** The one line that says how the number is made. */
  readonly line: string;
  /**
   * When the OLDEST of the counted readings was taken (the daemon keeps a login's last reading, so this is not when the page asked).
   * A login that is used up until a refill still ahead is left out: its number cannot move before that (unless all of them are).
   * Absent when no login counts, or when any counted one has no known age: the page then says no time rather than a wrong one.
   */
  readonly oldestReadAt?: number;
  /** Every login a press of "Check now" can read. */
  readonly checkIds: readonly string[];
}

/** How the total is made, said once, in plain words. Plans differ in size, so it is never given as an exact amount. */
export const TOTAL_LINE = 'Plans differ in size, so it is a guide.';

/** "Average of 2 logins." or, with some not counted, "Average of 4 of 7 logins." */
export const averageWords = (counted: number, of: number): string =>
  `Average of ${counted === of ? String(counted) : `${String(counted)} of ${String(of)}`} login${(counted === of ? counted : of) === 1 ? '' : 's'}.`;

/**
 * When a window is fresh again: the time alone if it is today, the short day and time otherwise. The space before AM or PM does not
 * break (U+00A0), so a narrow line breaks as "fresh again Sat Jan 2 / 10:00 AM", never before the AM or PM.
 */
const freshWords = (at: number, now: number, zone: string | undefined): string => {
  const today = at < startOfDay(now, zone) + DAY_MS;
  const when = today ? quotaWhen(at, now, zone, 'short').replace(/^\S+ /u, '') : quotaWhen(at, now, zone, 'short');
  return `fresh again ${when.replace(/ (AM|PM)$/u, '\u00a0$1')}`;
};

/**
 * How big each Claude plan is next to Pro: Pro 1, Max 5, Ultra 10 (the week is what is weighed). SOURCES, read on the maker's own
 * pages on 27 Dec 2026 (the help pages show no date of their own; the changelog is dated 30 Oct 2026):
 *   - Max: https://support.claude.com/en/articles/11049741 "The Max plan includes five times the Pro plan's usage every five hours
 *     and every week." (also https://claude.com/changelog/ultra-plan: "The Max plan includes five times Pro's usage.")
 *   - Ultra, called "Max 20x" until 30 Oct 2026: https://support.claude.com/en/articles/17728952 "The Ultra plan includes 10 times the
 *     Pro plan's usage every week." and https://claude.com/changelog/ultra-plan (title "The Max 20x plan is now called Ultra"):
 *     "Ultra ... includes 10 times the Pro plan's usage every week, and has no five-hour limit for verified accounts." So Ultra is 10, NOT 20.
 * No source for a number = no weighing by it: a plan we cannot place counts the logins as equal (`howMade`). When the maker changes a
 * size, change it here and the date above. Codex has its own table below, by PRICE (OpenAI gives only an order: help.openai.com/en/articles/9793128).
 * Source of the Max and Ultra sizes: support.claude.com pages above, read 28 Dec 2026: Max 5x and Ultra 10x of Pro every week.
 */
export const CLAUDE_PLAN_SIZES: Readonly<Record<string, number>> = { pro: 1, max: 5, ultra: 10 };
/**
 * What a person reads for a Codex plan word: Codex's own names for its three Pro plans (openai/codex, codex-rs/tui/src/subscription.rs,
 * read 28 Dec 2026: `prolite` is Pro 100, `pro` is Pro 200, `promax` is Pro 500). Any other word is shown capitalised as it is read.
 */
const CODEX_PRO_NAMES: Readonly<Record<string, string>> = { prolite: 'Pro 100', pro: 'Pro 200', promax: 'Pro 500' };
/** The plan as a person reads it: a Claude plan word capitalised; a Codex word by Codex's own name for it. */
const planNameOf = (kindId: string, planType: string): string => {
  const word = planType.toLowerCase();
  const named = kindId === 'chatgpt' && Object.hasOwn(CODEX_PRO_NAMES, word) ? CODEX_PRO_NAMES[word] : undefined;
  return named ?? `${planType.charAt(0).toUpperCase()}${planType.slice(1)}`;
};
/**
 * How big a Codex plan is, in the SAME unit as Claude's: 1 = one week of a 20-dollar plan (Claude Pro, Codex Plus). The sizes are BY PRICE:
 * Plus is 20 dollars (1), `prolite` (Pro 100) is 5, `pro` (Pro 200) is 10, `promax` (Pro 500) is 25. OpenAI states NO multiple of Plus for
 * any plan (https://learn.chatgpt.com/docs/pricing names the dollars, read 28 Dec 2026), so no source is claimed for a multiple and the page says
 * "by price" (`CODEX_BY_PRICE`). Any other word (team, business, free, an unknown one) has NO size here and is counted apart, named.
 * This record and `CLAUDE_PLAN_SIZES` are the ONLY places a plan word becomes a size: the bars, Home, Status, the "comes back" line and the totals all read
 * them through `creditSizeOf`.
 */
export const CODEX_PLAN_SIZES: Readonly<Record<string, number>> = { plus: 1, prolite: 5, pro: 10, promax: 25 };

/** The quiet line that says how a Codex number is made: its sizes are by price, not by anything OpenAI says. */
export const CODEX_BY_PRICE = 'Codex by price: OpenAI does not say how big each plan is.';

/**
 * What one login is worth in CREDITS, the unit both makers are counted in (1 credit = one week of a 20-dollar plan), from the plan word
 * its own tool or maker states; `undefined` where there is none. A name is never turned into a size.
 */
export function creditSizeOf(kindId: string, planWord: string | undefined): number | undefined {
  const word = planWord?.toLowerCase();
  const table = kindId === 'claude' ? CLAUDE_PLAN_SIZES : kindId === 'chatgpt' ? CODEX_PLAN_SIZES : undefined;
  return table !== undefined && word !== undefined && Object.hasOwn(table, word) ? table[word] : undefined;
}

/** The plan sizes in the order they are said: the biggest first, by kind. */
const PLAN_WORDS: Readonly<Record<'claude' | 'chatgpt', readonly (readonly [string, string])[]>> = {
  claude: [
    ['ultra', 'Ultra'],
    ['max', 'Max'],
    ['pro', 'Pro'],
  ],
  chatgpt: [
    ['promax', 'Pro 500'],
    ['pro', 'Pro 200'],
    ['prolite', 'Pro 100'],
    ['plus', 'Plus'],
  ],
};
/** The unit a plan size is counted in (a provider's own limit has its own unit, and the two are never mixed). */
const PLAN_UNIT = 'plan size';

/** How a kind's number is made, in one grey line; `onPage` is true only where a person must read it at once (a plan is NOT known). */
export interface HowMade {
  readonly words: string;
  readonly onPage: boolean;
}

export interface QuotaTogether {
  readonly total: TotalTogether;
  /** One row for each login, in the order the list came. */
  readonly rows: readonly StatusRow[];
  readonly kinds: readonly KindTogether[];
  /** The one short line under the numbers; empty where no kind has a number (there is nothing to say how it counts). */
  readonly note: string;
}

const KIND_ORDER = ['claude', 'chatgpt', 'glm', 'minimax'] as const;
const FIXED_LABELS: Readonly<Record<(typeof KIND_ORDER)[number], string>> = {
  claude: 'Claude',
  chatgpt: 'ChatGPT (Codex)',
  glm: 'GLM',
  minimax: 'MiniMax',
};

interface WeekFacts {
  /** Whole percent left; absent when nobody measured the week. */
  readonly left?: number;
  readonly resetsAt?: number;
  /** When the week was read, from the reading it came from; absent when no age is known. */
  readonly at?: number;
  readonly limit?: number;
  readonly unit?: string;
  readonly fiveLeft?: number;
  readonly fiveResetsAt?: number;
}

const instantMs = (at: string | undefined): number | undefined => {
  if (at === undefined) return undefined;
  const ms = Date.parse(at);
  return Number.isNaN(ms) ? undefined : ms;
};
const leftOf = (used: number): number => Math.max(0, Math.min(100, Math.round(100 - Math.round(used))));

/**
 * One window, with its percent, its reset and its age taken from the SAME reading: the login row's window when it says a percent
 * (the provider's own week only when it says the same number, which is how the daemon lays one over the other), else the provider's.
 */
function pick(
  row: { readonly usedPercent?: number; readonly resetsAt?: string },
  rowAt: string | undefined,
  provider: ProviderQuotaWindow | undefined,
  providerAt: string | undefined,
): { used?: number; resetsAt?: number; at?: number; provider?: ProviderQuotaWindow } {
  const sameReading =
    provider !== undefined && (row.usedPercent === undefined || provider.usedPercent === row.usedPercent);
  if (row.usedPercent !== undefined && !sameReading) {
    const resetsAt = instantMs(row.resetsAt);
    const at = instantMs(rowAt);
    return {
      used: row.usedPercent,
      ...(resetsAt === undefined ? {} : { resetsAt }),
      ...(at === undefined ? {} : { at }),
    };
  }
  if (row.usedPercent !== undefined) {
    const resetsAt = instantMs(row.resetsAt ?? provider?.resetsAt);
    const at = instantMs(rowAt ?? providerAt);
    return {
      used: row.usedPercent,
      ...(resetsAt === undefined ? {} : { resetsAt }),
      ...(at === undefined ? {} : { at }),
      provider,
    };
  }
  const resetsAt = instantMs(provider?.resetsAt);
  const at = instantMs(providerAt);
  return {
    ...(provider?.usedPercent === undefined ? {} : { used: provider.usedPercent }),
    ...(resetsAt === undefined ? {} : { resetsAt }),
    ...(at === undefined ? {} : { at }),
    ...(provider === undefined ? {} : { provider }),
  };
}

function weekFacts(login: LoginView, now: number): WeekFacts {
  const { fiveHour, weekly, provider } = login.usage;
  const windows = provider?.windows ?? [];
  const week = pick(
    weekly,
    login.usage.at,
    windows.find(window => window.label === 'week'),
    provider?.at,
  );
  const five = pick(
    fiveHour,
    login.usage.at,
    windows.find(window => window.label === '5h'),
    provider?.at,
  );
  const sized = week.provider?.limit !== undefined && week.provider.limit > 0 && week.provider.unit !== undefined;
  // The five hours are full again once their reset has passed, and a reading with no reset time is believed for five hours.
  const fiveLive =
    five.used !== undefined &&
    (five.resetsAt !== undefined
      ? five.resetsAt > now
      : five.at === undefined || now - five.at <= FIVE_HOUR_READING_MS);
  return {
    ...(week.used === undefined ? {} : { left: leftOf(week.used) }),
    ...(week.resetsAt === undefined ? {} : { resetsAt: week.resetsAt }),
    ...(week.at === undefined ? {} : { at: week.at }),
    ...(sized && week.provider !== undefined ? { limit: week.provider.limit, unit: week.provider.unit } : {}),
    ...(fiveLive && five.used !== undefined ? { fiveLeft: leftOf(five.used) } : {}),
    ...(fiveLive && five.resetsAt !== undefined ? { fiveResetsAt: five.resetsAt } : {}),
  };
}

/** Which kind a login belongs to; `own` kinds (another provider) exist only where a week was measured. */
function kindOfLogin(login: LoginView, measured: boolean): { readonly id: string; readonly label: string } | undefined {
  const source = login.environment?.quotaSource;
  if (source === 'zai-coding-plan') return { id: 'glm', label: FIXED_LABELS.glm };
  if (source === 'minimax-token-plan') return { id: 'minimax', label: FIXED_LABELS.minimax };
  if (login.provider === 'anthropic') return { id: 'claude', label: FIXED_LABELS.claude };
  if (login.provider === 'openai') return { id: 'chatgpt', label: FIXED_LABELS.chatgpt };
  if (login.store !== 'environment') {
    // The account a harness signs in to (Logins' own words, `harness-words.ts`), never the harness key itself.
    const account = harnessWords(login.harness)?.account;
    if (account === 'Claude') return { id: 'claude', label: FIXED_LABELS.claude };
    if (account === 'ChatGPT') return { id: 'chatgpt', label: FIXED_LABELS.chatgpt };
    // Any other program is named by its allowance, measured or not: one that cannot say what is left still has its row ("does not tell us").
    return { id: `other:${login.harness}`, label: planOfHarness(login.harness) };
  }
  if (!measured) return undefined;
  const preset = login.environment?.preset;
  return { id: `other:${preset?.id ?? source ?? login.id}`, label: preset?.label ?? 'API key' };
}

/** The zone-aware words of an instant: "Sunday 10:00 AM", and the date after it when it is more than six days ahead. */
export function quotaWhen(at: number, now: number, zone?: string, weekday: 'long' | 'short' = 'long'): string {
  const options = zone === undefined ? {} : { timeZone: zone };
  const part = (format: Intl.DateTimeFormatOptions): string =>
    new Intl.DateTimeFormat('en-US', { ...options, ...format }).format(at).replace(/\u202f/gu, ' ');
  const day = part({ weekday });
  const date = at - now > 6 * DAY_MS ? ` ${part({ month: 'short', day: 'numeric' })}` : '';
  return `${day}${date} ${part({ hour: 'numeric', minute: '2-digit' })}`;
}

const refillsIn = (at: number, now: number): string => {
  const minutes = Math.max(1, Math.round((at - now) / MINUTE_MS));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `refills in ${String(minutes)} min`;
  return `refills in ${String(hours)} h${rest === 0 ? '' : ` ${String(rest)} min`}`;
};

/** The name inside its own kind's block: the label alone ("ember"), since the block already says the kind. */
const shortName = (login: LoginView, full: string): string => {
  if (login.label === undefined || login.store === 'environment') return full;
  const at = full.indexOf(' · ');
  return at === -1 ? full : full.slice(at + 3);
};

interface Entry {
  readonly login: LoginView;
  readonly name: string;
  readonly facts: WeekFacts;
}

type Verdict =
  | { readonly counts: true }
  | { readonly counts: false; readonly reason: LeftOutReason; readonly words: string };

function verdictOf(entry: Entry, now: number, zone: string | undefined): Verdict {
  const { login, facts } = entry;
  // A login that is a key has nothing to sign in to: it needs its key, as the signed-out lines of the first page say.
  if (login.status.word === 'needs_sign_in')
    return { counts: false, reason: 'signed-out', words: login.store === 'environment' ? 'needs a key' : 'signed out' };
  if (login.disabled !== undefined) return { counts: false, reason: 'switched-off', words: 'switched off' };
  // Read, but this kind has no week to read (a one-window plan): said as it is, and nothing a press could change.
  if (facts.left === undefined && facts.fiveLeft !== undefined)
    return { counts: false, reason: 'no-week', words: 'no weekly number' };
  if (facts.left === undefined && cannotTell(login))
    return { counts: false, reason: 'does-not-tell', words: DOES_NOT_TELL };
  if (facts.left === undefined) return { counts: false, reason: 'not-measured', words: NOT_KNOWN_YET };
  if (facts.resetsAt !== undefined && facts.resetsAt <= now)
    return {
      counts: false,
      reason: 'refilled-not-read',
      words: `refilled ${quotaWhen(facts.resetsAt, facts.resetsAt, zone)}, not read since`,
    };
  // A week with no reset time is believed for a week: older than that, it is not known to be true any more.
  if (facts.resetsAt === undefined && facts.at !== undefined && now - facts.at > WEEK_READING_MS)
    return {
      counts: false,
      reason: 'not-read-recently',
      words: `not read for ${String(Math.floor((now - facts.at) / DAY_MS))} days`,
    };
  return { counts: true };
}

interface Row {
  readonly entry: Entry;
  left: number;
}

/** The kind's number from its rows: weighed by plan size only when every row reports a limit in one unit. */
function meanOf(rows: readonly Row[], weighed: boolean): number {
  if (rows.length === 0) return 0;
  if (!weighed) return rows.reduce((sum, row) => sum + row.left, 0) / rows.length;
  const total = rows.reduce((sum, row) => sum + (row.entry.facts.limit ?? 0), 0);
  return rows.reduce((sum, row) => sum + row.left * (row.entry.facts.limit ?? 0), 0) / total;
}

function refreshesOf(
  rows: readonly Row[],
  weighed: boolean,
  now: number,
  names: ReadonlyMap<string, string>,
  shorts: ReadonlyMap<string, string>,
  zone?: string,
) {
  const withReset = rows
    .filter(row => row.entry.facts.resetsAt !== undefined)
    .map(row => ({ row, at: row.entry.facts.resetsAt ?? 0 }))
    .sort((a, b) => a.at - b.at);
  const groups: { minute: number; at: number; rows: Row[] }[] = [];
  for (const { row, at } of withReset) {
    const minute = Math.floor(at / MINUTE_MS);
    const last = groups[groups.length - 1];
    if (last !== undefined && last.minute === minute) last.rows.push(row);
    else groups.push({ minute, at, rows: [row] });
  }
  const current = rows.map(row => ({ ...row }));
  const byId = new Map(current.map(row => [row.entry.login.id, row]));
  let before = Math.round(meanOf(current, weighed));
  return groups.map((group): Refresh => {
    for (const row of group.rows) {
      const live = byId.get(row.entry.login.id);
      if (live !== undefined) live.left = 100;
    }
    const after = Math.round(meanOf(current, weighed));
    const points = after - before;
    before = after;
    const full = group.rows.map(row => names.get(row.entry.login.id) ?? row.entry.login.id);
    const together = full.length > 1 ? `${full.join(' and ')} refill at the same time` : full.join('');
    const who = group.rows.map(row => shorts.get(row.entry.login.id) ?? row.entry.login.id);
    const when = quotaWhen(group.at, now, zone);
    return {
      at: group.at,
      when,
      whenShort: quotaWhen(group.at, now, zone, 'short'),
      names: who,
      points,
      words: `${when} · ${together} · room back ${String(points)}%`,
    };
  });
}

/**
 * What to say about how a kind's number is made. Claude and Codex alike: weighed by plan size when every counted login names a plan
 * whose size is known, else counted as equal, naming the login whose plan is not known. Codex adds that its sizes are by price
 * (`CODEX_BY_PRICE`). One plan only, or one login: nothing to say.
 */
function howMade(
  kindId: string,
  counted: readonly Row[],
  weighed: boolean,
  shorts: ReadonlyMap<string, string>,
): HowMade | undefined {
  if (counted.length < 2) return undefined;
  if (kindId !== 'claude' && kindId !== 'chatgpt') return undefined;
  const plans = counted.map(row => row.entry.login.status.planType?.toLowerCase());
  const unknown = counted.find(row => creditSizeOf(kindId, row.entry.login.status.planType) === undefined);
  if (unknown !== undefined) {
    // Every counted login on ONE and the same plan word, known size or not: the plain mean is exact, so there is nothing untrue to say.
    if (plans.every(plan => plan !== undefined && plan === plans[0])) return undefined;
    const name = shorts.get(unknown.entry.login.id) ?? unknown.entry.name;
    // A plan with a name (team, business, free) is a plan we know the NAME of and not the size; only an absent plan word is "not known".
    const words =
      unknown.entry.login.status.planType === undefined
        ? `Counted as equal: the plan of ${name} is not known.`
        : `Counted as equal: the size of ${name}'s plan is not known.`;
    return { words, onPage: true };
  }
  if (!weighed || new Set(plans).size < 2) return undefined;
  const present = PLAN_WORDS[kindId].filter(([key]) => plans.includes(key));
  const sizes = `Weighed by plan size: ${present.map(([key, word]) => `${word} ${String(creditSizeOf(kindId, key))}`).join(', ')}.`;
  return { words: kindId === 'chatgpt' ? `${sizes} ${CODEX_BY_PRICE}` : sizes, onPage: false };
}

/**
 * The five hours stop a kind when every counted login that STILL HAS A WEEK is empty and each says when it is back. A login whose week
 * is used up waits for the week, not for the five hours, so it is not looked at: no login with a week left = no box (the week itself
 * is empty, and the refresh line says when). The time is the first of THEIR times, never one of a login that cannot go on anyway.
 */
function fiveStopOf(
  counted: readonly Row[],
  now: number,
  zone: string | undefined,
): { readonly until: string; readonly logins: number } | undefined {
  const withWeek = counted.filter(row => Math.round(row.left) > 0);
  if (withWeek.length === 0) return undefined;
  const backs: number[] = [];
  for (const row of withWeek) {
    const { fiveLeft, fiveResetsAt } = row.entry.facts;
    if (fiveLeft === undefined || Math.round(fiveLeft) > 0 || fiveResetsAt === undefined || fiveResetsAt <= now)
      return undefined;
    backs.push(fiveResetsAt);
  }
  return { until: freshWords(Math.min(...backs), now, zone).replace(/^fresh again /u, ''), logins: backs.length };
}

/**
 * What a login that COUNTS in the page's own blocks weighs in the spending bars: the one owner of "whose block is it" is this file
 * (`kindOfLogin`), so the bars never sort logins again by program. The size is the login's worth in credits (`creditSizeOf`:
 * the plan word of either maker, Codex by price; `undefined` where its plan does not say). A kind with no bars (another maker's key,
 * whichever program runs it) answers nothing.
 */
function burnSizeOf(row: Pick<StatusRow, 'kindId' | 'credits'>): { readonly size: number | undefined } | undefined {
  if (row.kindId === 'claude' || row.kindId === 'chatgpt') return { size: row.credits };
  return undefined;
}

/** One login that COUNTS in a block of the page that has bars, and what it weighs there. */
export interface BurnRow {
  readonly id: string;
  /** The page's own name for it. */
  readonly name: string;
  readonly kindId: string;
  /** Its size next to Pro (1, 5, 10); absent where the plan is not known. */
  readonly size: number | undefined;
}

/**
 * The logins the spending bars add up, by the page's own rule: those that COUNT in a block of Claude or ChatGPT (one sign-in once;
 * a signed-out or switched-off login, and a key of another maker run in any program, are not there).
 */
export function burnRowsOf(logins: readonly LoginView[], now: number): readonly BurnRow[] {
  return quotaTogether(logins, now).rows.flatMap(row => {
    const weight = row.counts ? burnSizeOf(row) : undefined;
    return weight === undefined ? [] : [{ id: row.id, name: row.screen.name, kindId: row.kindId, size: weight.size }];
  });
}

/** The pure answer: one block per kind that has a login, from the list as `GET /v1/logins` sent it. */
export function quotaTogether(logins: readonly LoginView[], now: number, zone?: string): QuotaTogether {
  const chip = chipNames(logins);
  const names = new Map<string, string>();
  const shorts = new Map<string, string>();
  const byKind = new Map<string, { label: string; groups: Map<string, Entry[]> }>();
  logins.forEach((login, index) => {
    const name = chip[index] ?? login.id;
    names.set(login.id, name);
    shorts.set(login.id, shortName(login, name));
    const measured = weekFacts(login, now);
    const kind = kindOfLogin(login, measured.left !== undefined);
    if (kind === undefined) return;
    // A plan's size (the credit table, one for both makers) is its weight where the login reports no limit of its own (neither does).
    const planSize = creditSizeOf(kind.id, login.status.planType);
    const facts: WeekFacts =
      planSize !== undefined && measured.limit === undefined
        ? { ...measured, limit: planSize, unit: PLAN_UNIT }
        : measured;
    const block = byKind.get(kind.id) ?? { label: kind.label, groups: new Map<string, Entry[]>() };
    byKind.set(kind.id, block);
    // Every `store: host` login of one tool is the same sign-in: one group, counted once.
    const key = login.store === 'host' ? `host:${login.harness}` : login.id;
    const group = block.groups.get(key) ?? [];
    group.push({ login, name, facts });
    block.groups.set(key, group);
  });
  // A key (any environment login) can never be checked: the route answers "nothing to check", so a press never asks it. Nor is a login
  // whose key has run out: no read can bring its number before a ferret uses it.
  const canCheck = new Map(
    logins.map(login => [
      login.id as string,
      login.checkNow.available && login.store !== 'environment' && !isResting(login),
    ]),
  );
  const kinds: KindTogether[] = [];
  const every: Row[] = [];
  const statusRows: StatusRow[] = [];
  const screens = screenNames(logins);
  const screenOf = new Map(logins.map((login, index) => [login.id as string, screens[index] as ScreenName]));
  let sameSignIns = 0;
  for (const [id, block] of byKind) {
    const counted: Row[] = [];
    const members: Counted[] = [];
    const leftOut: LeftOut[] = [];
    const sameSignIn: { id: string; as: string }[] = [];
    sameSignIns += block.groups.size;
    const rowOf = (
      entry: Entry,
      why: { readonly reason: LeftOutReason; readonly words: string; readonly needs?: 'sign-in' | 'key' } | undefined,
    ): StatusRow => {
      const { login, facts } = entry;
      const planType = login.status.planType;
      return {
        id: login.id,
        name: names.get(login.id) ?? login.id,
        screen: screenOf.get(login.id) as ScreenName,
        kindId: id,
        plan: block.label,
        ...(planType === undefined ? {} : { size: planNameOf(id, planType) }),
        ...(creditSizeOf(id, planType) === undefined ? {} : { credits: creditSizeOf(id, planType) }),
        counts: why === undefined,
        ...(why !== undefined || facts.left === undefined ? {} : { week: facts.left }),
        ...(why !== undefined || facts.fiveLeft === undefined ? {} : { five: facts.fiveLeft }),
        ...(why !== undefined || facts.resetsAt === undefined ? {} : { resets: freshWords(facts.resetsAt, now, zone) }),
        ...(why !== undefined || facts.resetsAt === undefined ? {} : { weekResetsAt: facts.resetsAt }),
        ...(why !== undefined || facts.fiveResetsAt === undefined
          ? {}
          : { fiveResets: freshWords(facts.fiveResetsAt, now, zone) }),
        ...(why === undefined ? {} : { words: why.words, reason: why.reason }),
        ...(why?.needs === undefined ? {} : { needs: why.needs }),
        ...(login.budget !== undefined && login.budget.level !== 'ok' && why === undefined
          ? { paused: true as const }
          : {}),
        ...(why === undefined && isOldNumber(facts.at, now) ? { age: `read ${readAge(facts.at, now) ?? ''}` } : {}),
        ...(isResting(login) ? { resting: true as const } : {}),
        usedBy: login.usedBy.length,
      };
    };
    for (const group of block.groups.values()) {
      // The first of a shared sign-in that counts speaks for it; none counting, the first one says why.
      const entry = group.find(candidate => verdictOf(candidate, now, zone).counts) ?? group[0];
      if (entry === undefined) continue;
      for (const other of group) if (other !== entry) sameSignIn.push({ id: other.login.id, as: entry.name });
      const verdict = verdictOf(entry, now, zone);
      if (!verdict.counts || entry.facts.left === undefined) {
        const why = verdict.counts ? ({ reason: 'not-measured', words: NOT_KNOWN_YET } as const) : verdict;
        leftOut.push({
          id: entry.login.id,
          name: shorts.get(entry.login.id) ?? entry.name,
          reason: why.reason,
          words: why.words,
          ...(why.reason === 'refilled-not-read' && entry.facts.resetsAt !== undefined
            ? { refilledAt: entry.facts.resetsAt }
            : {}),
          ...(why.reason === 'signed-out'
            ? { needs: entry.login.store === 'environment' ? ('key' as const) : ('sign-in' as const) }
            : {}),
        });
        statusRows.push(
          rowOf(entry, {
            reason: why.reason,
            words: why.words,
            ...(why.reason === 'signed-out'
              ? { needs: entry.login.store === 'environment' ? ('key' as const) : ('sign-in' as const) }
              : {}),
          }),
        );
        continue;
      }
      const { facts, login } = entry;
      const weekLeft: number = entry.facts.left;
      const tighter = facts.fiveLeft !== undefined && facts.fiveLeft < weekLeft;
      const five =
        tighter && facts.fiveLeft !== undefined
          ? facts.fiveResetsAt !== undefined && facts.fiveResetsAt > now
            ? `5 h, ${refillsIn(facts.fiveResetsAt, now)} · week ${String(weekLeft)}% left`
            : `5 h · week ${String(weekLeft)}% left`
          : undefined;
      const paused = login.budget !== undefined && login.budget.level !== 'ok';
      counted.push({ entry, left: weekLeft });
      every.push({ entry, left: weekLeft });
      statusRows.push(rowOf(entry, undefined));
      members.push({
        id: login.id,
        name: entry.name,
        left: weekLeft,
        ...(facts.resetsAt === undefined ? {} : { resets: `refills ${quotaWhen(facts.resetsAt, now, zone, 'short')}` }),
        ...(paused ? { paused: true as const } : {}),
        ...(paused && five === undefined ? { weekWords: `week ${String(weekLeft)}% left` } : {}),
        ...(five === undefined || facts.fiveLeft === undefined ? {} : { fiveHour: five, fiveLeft: facts.fiveLeft }),
        ...(facts.fiveLeft === undefined ? {} : { five: facts.fiveLeft }),
      });
    }
    // Keep the lists in the order the logins came.
    const order = new Map(logins.map((login, index) => [login.id as string, index]));
    const place = (loginId: string): number => order.get(loginId) ?? 0;
    members.sort((a, b) => place(a.id) - place(b.id));
    leftOut.sort((a, b) => place(a.id) - place(b.id));
    const units = new Set(counted.map(row => row.entry.facts.unit));
    const weighed =
      counted.length >= 2 && counted.every(row => row.entry.facts.limit !== undefined) && units.size === 1;
    const how = howMade(id, counted, weighed, shorts);
    const fiveStop = fiveStopOf(counted, now, zone);
    const refreshes = refreshesOf(counted, weighed, now, names, shorts, zone);
    const next = refreshes.find(refresh => refresh.points > 0);
    kinds.push({
      id,
      label: block.label,
      ...(counted.length === 0 ? {} : { percent: Math.round(meanOf(counted, weighed)) }),
      counted: counted.length,
      of: block.groups.size,
      weighed,
      ...(how === undefined ? {} : { how }),
      ...(fiveStop === undefined ? {} : { fiveStop }),
      members,
      leftOut,
      ...(counted.length > 0
        ? {}
        : {
            nothing: leftOut.some(out => CHECKABLE.has(out.reason)) ? ('not-known' as const) : ('other' as const),
          }),
      checkIds:
        counted.length > 0
          ? []
          : leftOut.filter(out => CHECKABLE.has(out.reason) && canCheck.get(out.id) === true).map(out => out.id),
      missing: missingWords(leftOut),
      sameSignIn,
      ...(next === undefined ? {} : { next }),
      refreshes,
    });
  }
  const rank = (kind: KindTogether): number => {
    const at = (KIND_ORDER as readonly string[]).indexOf(kind.id);
    return at === -1 ? KIND_ORDER.length : at;
  };
  kinds.sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label));
  const order = new Map(logins.map((login, index) => [login.id as string, index]));
  statusRows.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  return {
    total: totalOf(every, kinds, sameSignIns, canCheck, now, zone, names, shorts),
    rows: statusRows,
    kinds,
    note: noteOf(kinds),
  };
}

/** What a login says of a program that has no way to tell what is left on an account. */
export const DOES_NOT_TELL = 'does not tell us';

/** A sign-in of a program whose allowance nobody can read (not Claude, not ChatGPT, not a key): a check would bring nothing. */
const cannotTell = (login: LoginView): boolean =>
  login.store !== 'environment' &&
  login.provider !== 'anthropic' &&
  login.provider !== 'openai' &&
  harnessWords(login.harness) === undefined;

/** The start of the viewer's day, as an instant: the zone's own midnight before `now`. */
function startOfDay(now: number, zone?: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    ...(zone === undefined ? {} : { timeZone: zone }),
    hourCycle: 'h23',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(now);
  const at = (type: string): number => Number(parts.find(part => part.type === type)?.value ?? 0);
  return now - ((at('hour') * 60 + at('minute')) * 60 + at('second')) * 1000;
}

/**
 * THE ONE TOTAL: the mean over every login that counts, each the same, across the kinds (the same arithmetic as a kind's number,
 * `meanOf` and `refreshesOf`, over all the rows at once; a total is never weighed, since plans of different makers are not one unit).
 * "Back today" is the weeks that filled again since the viewer's midnight and are not read yet: how many logins, and the points
 * the number gains once they are.
 */
function totalOf(
  every: readonly Row[],
  kinds: readonly KindTogether[],
  of: number,
  canCheck: ReadonlyMap<string, boolean>,
  now: number,
  zone: string | undefined,
  names: ReadonlyMap<string, string>,
  shorts: ReadonlyMap<string, string>,
): TotalTogether {
  const leftOut = kinds.flatMap(kind => kind.leftOut);
  const percent = every.length === 0 ? undefined : Math.round(meanOf(every, false));
  const next = refreshesOf(every, false, now, names, shorts, zone).find(refresh => refresh.points > 0);
  const day = startOfDay(now, zone);
  const today = leftOut.filter(out => out.refilledAt !== undefined && out.refilledAt >= day && out.refilledAt <= now);
  const back =
    percent === undefined || today.length === 0
      ? undefined
      : {
          logins: today.length,
          points:
            Math.round(
              (every.reduce((sum, row) => sum + row.left, 0) + 100 * today.length) / (every.length + today.length),
            ) - percent,
        };
  const moving = every.filter(row => row.left > 0 || (row.entry.facts.resetsAt ?? 0) <= now);
  const ages = (moving.length === 0 ? every : moving).map(row => row.entry.facts.at);
  const oldestReadAt =
    ages.length === 0 || ages.some(age => age === undefined) ? undefined : Math.min(...(ages as number[]));
  const old = every.filter(row => isOldNumber(row.entry.facts.at, now)).map(row => row.entry.login.id as string);
  const checkIds = [...leftOut.filter(out => CHECKABLE.has(out.reason)).map(out => out.id), ...old].filter(
    id => canCheck.get(id) === true,
  );
  return {
    ...(percent === undefined ? {} : { percent }),
    counted: every.length,
    of,
    missing: missingWords(leftOut),
    ...(next === undefined
      ? {}
      : {
          next: {
            at: next.at,
            when:
              next.at < day + DAY_MS
                ? new Intl.DateTimeFormat('en-US', {
                    ...(zone === undefined ? {} : { timeZone: zone }),
                    hour: 'numeric',
                    minute: '2-digit',
                  })
                    .format(next.at)
                    .replace(/\u202f/gu, ' ')
                : next.whenShort,
            points: next.points,
            logins: next.names.length,
            after: (percent ?? 0) + next.points,
          },
        }),
    ...(back === undefined ? {} : { back }),
    line: `${averageWords(every.length, of)} ${TOTAL_LINE}`,
    ...(oldestReadAt === undefined ? {} : { oldestReadAt }),
    checkIds,
  };
}

/** What a person's check can bring: the login is signed in and on, nobody has measured or read it (lately). */
const CHECKABLE: ReadonlySet<LeftOutReason> = new Set(['not-measured', 'refilled-not-read', 'not-read-recently']);

const MISSING_WORDS: Readonly<Record<LeftOutReason, string>> = {
  'signed-out': 'signed out',
  'switched-off': 'switched off',
  'not-measured': NOT_KNOWN_YET,
  'no-week': 'no weekly number',
  'refilled-not-read': 'not read since its refill',
  'not-read-recently': 'not read lately',
  'does-not-tell': 'do not tell us',
};

/** "1 signed out, 2 not known yet": who is missing from "4 of 7 logins counted", by reason, the signed-out first. */
function missingWords(leftOut: readonly LeftOut[]): string {
  const order: readonly LeftOutReason[] = [
    'signed-out',
    'switched-off',
    'not-measured',
    'no-week',
    'refilled-not-read',
    'not-read-recently',
    'does-not-tell',
  ];
  return order
    .map(reason => ({ reason, count: leftOut.filter(out => out.reason === reason).length }))
    .filter(each => each.count > 0)
    .map(each => `${String(each.count)} ${MISSING_WORDS[each.reason]}`)
    .join(', ');
}

function noteOf(kinds: readonly KindTogether[]): string {
  if (!kinds.some(kind => kind.percent !== undefined)) return '';
  const weighed = kinds.filter(kind => kind.weighed);
  if (weighed.length === 0) return QUOTA_TOGETHER_NOTE;
  if (weighed.length === kinds.length) return 'Weighed by plan size.';
  return `Weighed by plan size: ${weighed.map(kind => kind.label).join(', ')}. Every other login counts the same.`;
}
