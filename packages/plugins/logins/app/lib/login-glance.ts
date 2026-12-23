/**
 * WHAT ONE LOGIN SAYS AT A GLANCE, for the strip under the composer (features/quota-readout.tsx): a short name and ONE plain
 * thing, in words a person reads without learning a code ("62% left in 5 h", "needs sign-in", "no usage data"). The strip draws a
 * chip per login from this; it owns no sentence of its own.
 *
 * Three rules the daemon side already enforces and this must not undo:
 *   - unknown is not zero. A login nobody measured says "no usage data", never a confident "100% left" — and a login nobody has
 *     checked yet (`checking`, `refresh_due`) is not "ready" either.
 *   - an auth failure is not a quota. A login that needs sign-in says so; that is a different problem.
 *   - AT LIMIT is not merely "0% left". It is the state that stops work, so it says so and takes the one loud tone.
 *
 * Numbers from the daemon are percent USED; the chip says percent LEFT, because that is what a person asks ("can I still work?").
 * The name is never an email: a login is "Claude", "DeepSeek" or the owner's own label.
 */

import { harnessWords } from '../../contract/harness-words.ts';
import { keyRefused, type LoginView } from '../../contract/index.ts';
import { quotaMoneyText, quotaResetsIn } from './quota-text.ts';

/** What the usage of one login measured. Every field is present only when something measured it. */
export interface LoginQuotaFacts {
  /** `false`: the login needs signing in, so there is no usage to report. */
  readonly authOk?: boolean;
  readonly fiveHourPercent?: number;
  readonly weeklyPercent?: number;
  readonly fiveHourResetAt?: number;
  readonly weeklyResetAt?: number;
  readonly atLimit?: boolean;
  readonly balance?: { readonly amount: number; readonly currency: string };
  readonly spendUsd?: number;
}

const whole = (percent: number | undefined): number | undefined =>
  percent === undefined ? undefined : Math.round(percent);
const instantMs = (at: string | undefined): number | undefined => {
  if (at === undefined) return undefined;
  const ms = Date.parse(at);
  return Number.isNaN(ms) ? undefined : ms;
};

/** What a login's usage says, in the readout's terms. Nothing is invented: an unmeasured field is left out. */
export function quotaOf(login: LoginView): LoginQuotaFacts | null {
  if (login.status.word === 'needs_sign_in') return { authOk: false };
  const { fiveHour, weekly, provider } = login.usage;
  const five = whole(fiveHour.usedPercent);
  const week = whole(weekly.usedPercent);
  const fiveReset = instantMs(fiveHour.resetsAt);
  const weekReset = instantMs(weekly.resetsAt);
  const windows = provider?.windows ?? [];
  const providerFive = windows.find(window => window.label === '5h');
  const providerWeek = windows.find(window => window.label === 'week');
  const fivePercent = five ?? whole(providerFive?.usedPercent);
  const weekPercent = week ?? whole(providerWeek?.usedPercent);
  const atLimit =
    provider?.exhausted === true ||
    (fivePercent !== undefined && fivePercent >= 100) ||
    (weekPercent !== undefined && weekPercent >= 100);
  const spend = provider?.spend?.amountUsd;
  const facts: LoginQuotaFacts = {
    ...(fivePercent === undefined ? {} : { fiveHourPercent: fivePercent }),
    ...(weekPercent === undefined ? {} : { weeklyPercent: weekPercent }),
    ...(fiveReset === undefined ? {} : { fiveHourResetAt: fiveReset }),
    ...(weekReset === undefined ? {} : { weeklyResetAt: weekReset }),
    ...(atLimit ? { atLimit: true } : {}),
    ...(provider?.balance === undefined ? {} : { balance: provider.balance }),
    ...(spend === undefined ? {} : { spendUsd: spend }),
  };
  return Object.keys(facts).length === 0 ? null : facts;
}

/** How loud a chip is: only a login running out, at its limit or needing sign-in takes colour. */
export type GlanceTone = 'quiet' | 'ok' | 'warn' | 'err';

export interface Glance {
  /** The one plain thing: "62% left in 5 h". */
  readonly text: string;
  readonly tone: GlanceTone;
  /** The longer answer for a tooltip and a screen reader: both windows, with the time until each resets. */
  readonly detail: string;
}

const left = (used: number): number => Math.max(0, Math.min(100, 100 - used));
const usedTone = (used: number): GlanceTone => (used >= 90 ? 'err' : used >= 75 ? 'warn' : 'ok');

/** The one thing a login says, and why. `now` is injected so the reset times in the detail are output a test can pin. */
export function loginGlance(login: LoginView, now: number): Glance {
  const word = login.status.word;
  if (word === 'needs_sign_in' && login.store === 'environment')
    return {
      text: 'needs a key',
      tone: 'err',
      detail: 'Add its key: Settings › Logins says which one. No usage is reported until then.',
    };
  if (keyRefused(login))
    return {
      text: 'key refused',
      tone: 'err',
      detail: 'The provider refused its key. Change it under Settings › Logins.',
    };
  if (word === 'needs_sign_in')
    return {
      text: 'needs sign-in',
      tone: 'err',
      detail: 'Sign this login in under Settings › Logins. No usage is reported until then.',
    };
  if (word === 'checking') return { text: 'checking…', tone: 'quiet', detail: 'Nobody has checked this login yet.' };
  if (word === 'refresh_due')
    return { text: 'refresh due', tone: 'warn', detail: 'This login’s sign-in needs a refresh soon.' };
  const facts = quotaOf(login);
  const none = {
    text: 'no usage data',
    tone: 'quiet',
    detail: 'Nothing has measured this login’s usage yet (an API-key login has no quota window).',
  } as const;
  if (facts === null) return none;
  const five = facts.fiveHourPercent;
  const week = facts.weeklyPercent;
  const fiveIn = quotaResetsIn(facts.fiveHourResetAt, now);
  const weekIn = quotaResetsIn(facts.weeklyResetAt, now);
  const detail = [
    five === undefined
      ? null
      : `5-hour window: ${String(left(five))}% left${fiveIn === null ? '' : `, resets in ${fiveIn}`}`,
    week === undefined
      ? null
      : `Weekly window: ${String(left(week))}% left${weekIn === null ? '' : `, resets in ${weekIn}`}`,
    facts.atLimit === true ? 'At its limit: work is blocked until the window resets.' : null,
  ]
    .filter(part => part !== null)
    .join('\n');
  if (facts.atLimit === true) return { text: 'at limit', tone: 'err', detail };
  // The tighter window is the one that decides whether work can go on, so it is the one said.
  if (five !== undefined && (week === undefined || five >= week))
    return { text: `${String(left(five))}% left in 5 h`, tone: usedTone(five), detail };
  if (week !== undefined) return { text: `${String(left(week))}% left this week`, tone: usedTone(week), detail };
  const money = quotaMoneyText(facts);
  return money === null ? none : { text: money, tone: 'quiet', detail: `Usage: ${money}` };
}

/** "Claude", "Codex", "DeepSeek": the harness as a person says it, or the provider an environment login is for. */
const baseName = (login: LoginView): string =>
  login.store === 'environment'
    ? (login.environment?.preset?.label ?? 'API key')
    : (harnessWords(login.harness)?.short ?? login.harness);

/**
 * Short names for a strip of chips, in the same order: the harness or provider ("Claude", "DeepSeek"), with the owner's own label
 * after it when there is one ("Codex · kirin"; an environment login's label replaces the provider).
 * Never an email. Two logins that would read the same get a number, so a chip is never mistaken for its neighbour.
 */
export function chipNames(logins: readonly LoginView[]): readonly string[] {
  const names = logins.map(login =>
    login.label === undefined
      ? baseName(login)
      : login.store === 'environment'
        ? login.label
        : `${baseName(login)} · ${login.label}`,
  );
  const seen = new Map<string, number>();
  const total = new Map<string, number>();
  for (const name of names) total.set(name, (total.get(name) ?? 0) + 1);
  return names.map(name => {
    if ((total.get(name) ?? 0) < 2) return name;
    const nth = (seen.get(name) ?? 0) + 1;
    seen.set(name, nth);
    return nth === 1 ? name : `${name} ${String(nth)}`;
  });
}

/** Lower first: what needs the person leads the strip, so it is the last thing to fall into "+N". */
export function attentionRank(tone: GlanceTone): number {
  switch (tone) {
    case 'err':
      return 0;
    case 'warn':
      return 1;
    case 'ok':
      return 2;
    case 'quiet':
      return 3;
  }
}

/**
 * How many chips fit one row of `available` px beside a "+N" button `moreWidth` wide. All of them when they all fit; else as many as
 * leave room for "+N" (never fewer than one); all of them when the row has no width to measure (a server render, a test).
 */
export function fitCount(widths: readonly number[], available: number, gap: number, moreWidth: number): number {
  if (available <= 0 || widths.length === 0) return widths.length;
  const row = (count: number): number =>
    widths.slice(0, count).reduce((sum, width) => sum + width, 0) + gap * Math.max(0, count - 1);
  if (row(widths.length) <= available) return widths.length;
  for (let count = widths.length - 1; count >= 1; count -= 1)
    if (row(count) + gap + moreWidth <= available) return count;
  return 1;
}
