/**
 * WHAT ONE LOGIN'S USAGE MEASURED, and its short name, for a computer's first page (`home-logins-model.ts`).
 *
 * Three rules the daemon side already enforces and this must not undo:
 *   - unknown is not zero. A window nobody measured is left out of the facts, never a confident "100% left".
 *   - an auth failure is not a quota. A login that needs sign-in has `authOk: false` and no usage.
 *   - AT LIMIT is not merely "0% left". It is the state that stops work, so it is its own fact.
 *
 * Numbers from the daemon are percent USED. The name is never an email: a login is "Claude", "DeepSeek" or the owner's own label.
 */

import { harnessWords } from '../../contract/harness-words.ts';
import type { LoginView } from '../../contract/index.ts';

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
