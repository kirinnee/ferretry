/**
 * WHAT A COMPUTER'S FIRST PAGE SAYS ABOUT ITS LOGINS, as pure functions of `GET /v1/logins` (`HOME_SLOTS.left` and the signed-out
 * lines of `HOME_SLOTS.needs`). Two panels, one list: neither reads anything.
 *
 *   - The daemon says percent USED; the page says percent LEFT.
 *   - Unknown is not zero: a window nobody measured is left out, and a login with nothing measured is named at the end of the
 *     card ("No usage data: OpenRouter, ElevenLabs"), never drawn as a bar.
 *   - A login that is signed out has no usage to report, so it is NOT in "What is left" (it is in "Needs you"), unless every
 *     login is signed out: then one line says so.
 *   - Names are `chipNames`: the harness or provider, and the owner's own label. Never an email.
 */
import type { LoginView } from '../../contract/index.ts';
import { chipNames } from '../../contract/index.ts';
import { quotaOf } from './login-glance.ts';
import { formatQuotaMoney } from './quota-text.ts';

/** The most logins "What is left" draws before "Show all N". */
export const LEFT_VISIBLE = 6;
/** The most lines "Signed out" draws before it folds the rest into one. */
const SIGNED_OUT_LINES = 4;

const DAY_MS = 86_400_000;

/** Whole percent left, from the daemon's percent USED. */
export const percentLeft = (used: number): number => Math.max(0, Math.min(100, Math.round(100 - used)));

/**
 * When a window is full again, in short words: "refills in 1 h 40 min" within a day, else "refills Sat" (the weekday in the viewer's own
 * zone). `undefined` when the instant is unknown or already past: a stale reset time is not shown as a promise.
 */
export function fullAgain(at: string | undefined, now: number): string | undefined {
  if (at === undefined) return undefined;
  const ms = Date.parse(at);
  if (Number.isNaN(ms) || ms <= now) return undefined;
  if (ms - now >= DAY_MS) return `refills ${new Intl.DateTimeFormat('en-US', { weekday: 'short' }).format(ms)}`;
  const minutes = Math.max(1, Math.round((ms - now) / 60_000));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `refills in ${String(minutes)} min`;
  return `refills in ${String(hours)} h${rest === 0 ? '' : ` ${String(rest)} min`}`;
}

interface LeftWindow {
  readonly left: number;
  readonly resets?: string;
}

/** One login of "What is left", ready to hand to `LoginUsage`. */
export interface LeftRow {
  readonly id: string;
  readonly name: string;
  readonly fiveHour?: LeftWindow;
  readonly week?: LeftWindow;
  readonly money?: string;
  /** Said at the end of the name's line where the login is not simply fine: "Out of quota", "paused by your limit". */
  readonly state?: string;
}

export type LeftCard =
  /** Not a single login on this machine. */
  | { readonly kind: 'none' }
  /** Every login is signed out: nothing to report but that. */
  | { readonly kind: 'all-signed-out' }
  | {
      readonly kind: 'rows';
      /** Lowest first; the card draws the first {@link LEFT_VISIBLE} and "Show all" the rest. */
      readonly rows: readonly LeftRow[];
      /** Logins nobody measured, by name. */
      readonly unmeasured: readonly string[];
      /** The ids of those logins, in the same order (a view that names some of them elsewhere says only the rest). */
      readonly unmeasuredIds: readonly string[];
    };

const isSignedOut = (login: LoginView): boolean => login.status.word === 'needs_sign_in';
const isPausedByBudget = (login: LoginView): boolean => login.budget !== undefined && login.budget.level !== 'ok';
const isSwitchedOff = (login: LoginView): boolean => login.disabled !== undefined;

interface Ranked {
  readonly row: LeftRow;
  /** 0: at its limit or paused; 1: has a window, lowest tighter-window first; 2: money; 3: switched off. */
  readonly group: 0 | 1 | 2 | 3;
  readonly tight: number;
}

/** What "What is left" holds, from the list as the daemon sent it. `now` is injected so the reset words are output a test can pin. */
export function leftCard(logins: readonly LoginView[], now: number): LeftCard {
  if (logins.length === 0) return { kind: 'none' };
  const names = chipNames(logins);
  const ranked: Ranked[] = [];
  const unmeasured: string[] = [];
  const unmeasuredIds: string[] = [];
  let signedIn = 0;
  logins.forEach((login, index) => {
    if (isSignedOut(login)) return;
    signedIn += 1;
    const name = names[index] ?? login.id;
    const facts = quotaOf(login);
    const paused = isPausedByBudget(login);
    const off = isSwitchedOff(login);
    const fiveUsed = facts?.fiveHourPercent;
    const weekUsed = facts?.weeklyPercent;
    const fiveResets = fullAgain(login.usage.fiveHour.resetsAt, now);
    const weekResets = fullAgain(login.usage.weekly.resetsAt, now);
    const money =
      facts?.balance === undefined
        ? undefined
        : `${formatQuotaMoney(facts.balance.amount, facts.balance.currency)} left`;
    const atLimit = facts?.atLimit === true;
    const measured = fiveUsed !== undefined || weekUsed !== undefined || money !== undefined || atLimit;
    if (!measured && !paused && !off) {
      unmeasured.push(name);
      unmeasuredIds.push(login.id);
      return;
    }
    const fiveHour: LeftWindow | undefined =
      fiveUsed === undefined
        ? undefined
        : { left: percentLeft(fiveUsed), ...(fiveResets === undefined ? {} : { resets: fiveResets }) };
    const week: LeftWindow | undefined =
      weekUsed === undefined
        ? undefined
        : { left: percentLeft(weekUsed), ...(weekResets === undefined ? {} : { resets: weekResets }) };
    // "0% left" already says it: the words are for a limit the number does not show.
    const empty = [fiveHour, week].some(window => window !== undefined && Math.round(window.left) <= 0);
    const state = off
      ? 'Switched off'
      : paused
        ? 'Paused by your limit'
        : atLimit && !empty
          ? 'Out of quota'
          : undefined;
    const row: LeftRow = {
      id: login.id,
      name,
      ...(fiveHour === undefined ? {} : { fiveHour }),
      ...(week === undefined ? {} : { week }),
      ...(money === undefined ? {} : { money }),
      ...(state === undefined ? {} : { state }),
    };
    const lefts = [fiveHour?.left, week?.left].filter((left): left is number => left !== undefined);
    const tight = lefts.length === 0 ? Number.POSITIVE_INFINITY : Math.min(...lefts);
    ranked.push({ row, group: off ? 3 : atLimit || paused ? 0 : lefts.length > 0 ? 1 : 2, tight });
  });
  if (signedIn === 0) return { kind: 'all-signed-out' };
  const order = ranked
    .map((entry, at) => ({ entry, at }))
    .sort((a, b) => a.entry.group - b.entry.group || a.entry.tight - b.entry.tight || a.at - b.at)
    .map(({ entry }) => entry.row);
  return { kind: 'rows', rows: order, unmeasured, unmeasuredIds };
}

/** "No usage data: OpenRouter, ElevenLabs". */
export const unmeasuredWords = (names: readonly string[]): string => `No usage data: ${names.join(', ')}`;

export type SignedOutLine =
  /** `needs`: a login that is a key has nothing to sign in to; it needs its key, as Settings › Logins and Runtimes say it. */
  | { readonly kind: 'login'; readonly id: string; readonly title: string; readonly needs: 'sign-in' | 'key' }
  | { readonly kind: 'more'; readonly count: number; readonly title: string; readonly needs: 'sign-in' | 'either' };

/**
 * One line per login that needs a sign-in or its key, never twice. Past {@link SIGNED_OUT_LINES} the last line says how many more
 * there are ("3 more logins are signed out") instead of naming them, and leads to the full list.
 */
export function signedOutLines(logins: readonly LoginView[]): readonly SignedOutLine[] {
  const names = chipNames(logins);
  const out: Extract<SignedOutLine, { kind: 'login' }>[] = [];
  logins.forEach((login, index) => {
    if (!isSignedOut(login) || login.disabled !== undefined) return;
    const name = names[index] ?? login.id;
    out.push(
      login.store === 'environment'
        ? { kind: 'login', id: login.id, title: `${name} needs a key`, needs: 'key' }
        : { kind: 'login', id: login.id, title: `${name} is signed out`, needs: 'sign-in' },
    );
  });
  if (out.length <= SIGNED_OUT_LINES) return out;
  const rest = out.slice(SIGNED_OUT_LINES - 1);
  const more = String(rest.length);
  return [
    ...out.slice(0, SIGNED_OUT_LINES - 1),
    rest.some(line => line.needs === 'key')
      ? { kind: 'more', count: rest.length, title: `${more} more logins need a sign-in or a key`, needs: 'either' }
      : { kind: 'more', count: rest.length, title: `${more} more logins are signed out`, needs: 'sign-in' },
  ];
}

/** One login its own budget holds: the period that holds it, the limit it reached and when it starts again. */
export interface PausedLine {
  readonly id: string;
  readonly title: string;
  readonly period: 'daily' | 'weekly';
  /** What the owner set and the spend reached, in dollars. */
  readonly limitUsd: number;
  readonly resetsAtMs: number;
}

const LEVEL_RANK = { ok: 0, over_trigger: 1, over_hard: 2 } as const;

/**
 * The logins that their budget holds ("X is paused by your limit"), from the budget each row of `GET /v1/logins` already carries.
 * Of two periods the worse level speaks, and between equals the one that lasts longer (the same rule the daemon pauses by).
 * A login whose meter has not read yet (`measured: false`) is held by nothing.
 */
export function pausedLines(logins: readonly LoginView[]): readonly PausedLine[] {
  const names = chipNames(logins);
  const lines: PausedLine[] = [];
  logins.forEach((login, index) => {
    const budget = login.budget;
    if (budget === undefined || !budget.measured || budget.level === 'ok') return;
    const held = (['daily', 'weekly'] as const)
      .flatMap(period => {
        const view = budget[period];
        if (view === undefined || view.level === 'ok') return [];
        const limit = view.level === 'over_hard' ? view.hard : view.trigger;
        return limit === undefined ? [] : [{ period, level: view.level, limit, resetsAtMs: Date.parse(view.resetsAt) }];
      })
      .filter(entry => !Number.isNaN(entry.resetsAtMs))
      .sort((a, b) => LEVEL_RANK[b.level] - LEVEL_RANK[a.level] || b.resetsAtMs - a.resetsAtMs)[0];
    if (held === undefined) return;
    lines.push({
      id: login.id,
      title: `${names[index] ?? login.id} is paused by your limit`,
      period: held.period,
      limitUsd: held.limit,
      resetsAtMs: held.resetsAtMs,
    });
  });
  return lines;
}

/** "$20", "$12.50": a whole amount drops its cents. */
const dollars = (usd: number): string => (Number.isInteger(usd) ? `$${String(usd)}` : `$${usd.toFixed(2)}`);

/** When it starts again, in the viewer's own zone: "12:00 AM" within a day, "Mon 12:00 AM" after that. */
export function startsAgain(resetsAtMs: number, nowMs: number, zone?: string): string {
  const options = zone === undefined ? {} : { timeZone: zone };
  const time = new Intl.DateTimeFormat('en-US', { ...options, hour: 'numeric', minute: '2-digit' }).format(resetsAtMs);
  if (resetsAtMs - nowMs < DAY_MS) return time;
  return `${new Intl.DateTimeFormat('en-US', { ...options, weekday: 'short' }).format(resetsAtMs)} ${time}`;
}

/** "You set $20 a day and it is spent. It starts again at 12:00 AM." */
export const pausedWhy = (line: PausedLine, nowMs: number, zone?: string): string =>
  `You set ${dollars(line.limitUsd)} a ${line.period === 'daily' ? 'day' : 'week'} and it is spent. It starts again at ${startsAgain(line.resetsAtMs, nowMs, zone)}.`;
