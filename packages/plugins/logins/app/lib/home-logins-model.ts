/**
 * WHAT A COMPUTER'S FIRST PAGE SAYS ABOUT ITS LOGINS THAT NEED THE PERSON, as pure functions of `GET /v1/logins` (the signed-out and
 * paused lines of `HOME_SLOTS.needs`). What is LEFT is the Status card's (`home-left-panel.tsx`), from Logins' `quotaTogether`.
 *
 *   - Names are `chipNames`, the PLAIN name: the harness or provider, and the owner's own label. These lines are notices, so never an email.
 */
import type { LoginView } from '../../contract/index.ts';
import { chipNames } from '../../contract/index.ts';

/** The most lines "Signed out" draws before it folds the rest into one. */
const SIGNED_OUT_LINES = 4;

const DAY_MS = 86_400_000;

const isSignedOut = (login: LoginView): boolean => login.status.word === 'needs_sign_in';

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
