/**
 * What the Sign-ins tab SAYS — the pure half (docs/design/account-model.md §3.2, §4.2, §4.6).
 *
 * The daemon owns the facts: the status word and its sentence, the usage windows, who uses a login and what signing it
 * out would do. This module owns only the prose around them, so every sentence a person reads is pinned by a test, and
 * two screens cannot word one login two ways.
 *
 * - **A login is named by who it is** ("you@example.com (studio laptop)"): its email, else its plan, else where its sign-in comes
 *   from, in the words its runtime uses ("Claude · signed in on this machine", "Claude · Anthropic") — never by an id or a
 *   folder. The id shows only on an "id" line.
 * - **Unknown is never zero.** A usage window nobody measured is "Not measured yet", not an empty bar.
 * - **Signing in says how many runtimes it changes.**
 */

import type { HarnessKey } from '@ferretry/core-ferrets/contract';
import { harnessCommandWord, harnessName, harnessWords, supportedHarnessKeys } from '../../contract/harness-words.ts';
import {
  chipNames,
  keyRefused,
  type LoginList,
  type LoginStatusWord,
  type LoginUsageWindow,
  type LoginView,
} from '../../contract/index.ts';
import { timeUntil } from './harness-login-model.ts';

export type HarnessKind = HarnessKey;

/** The harnesses Logins has behaviour for, Claude Code first. */
export const HARNESSES: readonly HarnessKind[] = supportedHarnessKeys();

/** Every CLI a login drives, Claude Code first: both for an environment login with a `claude-code:` and a `codex:` half. */
export const loginHarnesses = (login: LoginView): readonly HarnessKind[] => login.harnesses;

/** Which list a login stands in: one CLI's, or `both`. */
export type LoginScope = HarnessKind | 'both';

/** Which CLIs a list of harnesses covers, as one scope. An empty list cannot happen; it reads as Claude. */
export const scopeOfHarnesses = (harnesses: readonly HarnessKind[]): LoginScope => {
  if (supportedHarnessKeys().every(key => harnesses.includes(key))) return 'both';
  const [first] = supportedHarnessKeys();
  return harnesses[0] ?? first ?? 'both';
};

export const plural = (count: number, one: string, many = `${one}s`): string =>
  `${String(count)} ${count === 1 ? one : many}`;

/** "Claude", "Codex": the harness as a person says it. */
const harnessWord = (harness: HarnessKind): string => harnessWords(harness)?.short ?? harness;

/** Where a login's sign-in comes from, in the words its runtime uses (the same table as Runtimes' `runtimeDisplayName`). */
const signInSource = (login: LoginView): string => {
  switch (login.store) {
    case 'host':
      return 'signed in on this machine';
    case 'ferretry':
      return harnessWords(login.harness)?.signIn ?? 'sign-in';
    case 'environment':
      return login.environment?.preset?.label ?? 'API key';
  }
};

/** "Claude · signed in on this machine", "Claude · Anthropic": what kind of login it is, with no id in it. */
const loginKind = (login: LoginView): string => `${harnessWord(login.harness)} · ${signInSource(login)}`;

/** "you@example.com (studio laptop)": how a login is named everywhere — its email, else its plan, else its kind; then the owner's label. */
export const loginName = (login: LoginView): string => {
  const plan = login.status.planType;
  const who = login.email ?? (plan === undefined ? loginKind(login) : `${loginKind(login)} — ${plan}`);
  return login.label === undefined ? who : `${who} (${login.label})`;
};

/** One runtime a login is used by; `note` is " (made automatically)" on a runtime Runtimes made from the login itself. */
export interface UsedByName {
  /** Its stored name, which its page is found by. */
  readonly name: string;
  /** What a person calls it, where that is another word. */
  readonly shown?: string;
  readonly note?: string;
}

/**
 * The "Used by" line split so a surface can link each name: `lead` is "Used by 1 runtime (made automatically):" or
 * "Used by 2 runtimes:". `names` is empty when no runtime was made automatically (the line is then only a count, its names
 * one hover away), since a hand-made runtime is the person's own and needs no explaining.
 */
export const loginUsedBy = (
  login: LoginView,
  /** What the login's card is called: the runtime made from the login itself has that name everywhere else too. */
  title?: string,
): { readonly lead: string; readonly names: readonly UsedByName[] } => {
  const count = plural(login.usedBy.length, 'runtime');
  const auto = new Set(login.usedByDerived ?? []);
  const made = login.usedBy.filter(name => auto.has(name));
  if (made.length === 0) return { lead: `Used by ${count}`, names: [] };
  const all = made.length === login.usedBy.length;
  return {
    lead: `Used by ${count}${all ? ' (made automatically):' : ':'}`,
    names: login.usedBy.map(name => ({
      name,
      ...(title !== undefined && name === login.id && auto.has(name) ? { shown: title } : {}),
      ...(!all && auto.has(name) ? { note: ' (made automatically)' } : {}),
    })),
  };
};

/** "Used by 3 runtimes", "Used by 1 runtime (made automatically): ds", or "Not used yet". */
export const loginUse = (login: LoginView, title?: string): string => {
  if (login.usedBy.length === 0) return 'Not used yet';
  const { lead, names } = loginUsedBy(login, title);
  return names.length === 0
    ? lead
    : `${lead} ${names.map(entry => `${entry.shown ?? entry.name}${entry.note ?? ''}`).join(', ')}`;
};

/** "Copied slot from studio-mac" for an empty slot a clone made. */
export const slotBadge = (login: LoginView): string | null =>
  login.clonedFrom === undefined ? null : `Copied slot from ${login.clonedFrom}`;

/** The mark and word a login is drawn with: its status, or "Key refused" when its provider said no to the stored key. */
export const shownStatus = (login: LoginView): { readonly word: LoginStatusWord; readonly label: string } =>
  keyRefused(login)
    ? { word: 'needs_sign_in', label: 'Key refused' }
    : { word: login.status.word, label: login.status.label };

/**
 * The NAME of the secret the provider refused, when it can only be one: the login names exactly one and holds no other key. A
 * refusal does not say which key it was about, so with several nothing is offered for replacing: it could be a good one.
 */
export const refusedKey = (login: LoginView): string | null => {
  const { variables = [], missingSecrets = [] } = login.environment ?? {};
  const names = new Set(variables.flatMap(variable => (variable.kind === 'secret' ? variable.secrets : [])));
  const [name] = names;
  const sure = names.size === 1 && missingSecrets.length === 0 && variables.every(({ kind }) => kind !== 'hidden');
  return keyRefused(login) && sure && name !== undefined ? name : null;
};

/** The sentence under the status on a login's page. */
export const loginExplanation = (login: LoginView): string => {
  if (keyRefused(login))
    return refusedKey(login) === null
      ? 'The provider refused a key of this login when asked for its usage. Change the right one in Settings › Secrets.'
      : 'The provider refused this key when asked for its usage. Paste a new one.';
  const missing = login.environment?.missingSecrets.length ?? 0;
  if (missing > 0)
    return missing === 1 ? 'Its key is not on this machine yet.' : 'Its keys are not on this machine yet.';
  if (login.status.word === 'needs_sign_in' && login.clonedFrom !== undefined)
    return `Empty slot. It was copied from ${login.clonedFrom} without the login itself. Sign in once and every runtime that uses it can launch.`;
  return login.status.explanation;
};

/** The sign-in button: "Finish sign-in for 3 runtimes" when one sign-in fixes several. */
export const finishSignInLabel = (login: LoginView): string =>
  login.usedBy.length > 1 ? `Finish sign-in for ${String(login.usedBy.length)} runtimes` : 'Finish sign-in';

/** What a sign-in covers, in the panel's header note. */
export const signInCoverage = (login: LoginView, machineName: string): string =>
  login.usedBy.length === 0
    ? `The login is kept on ${machineName}. Nothing uses it yet.`
    : `The login is kept on ${machineName}. Every runtime that uses it (${plural(login.usedBy.length, 'runtime')}) can launch once it is done.`;

/** After a sign-in: "Signed in. 3 runtimes can launch now." */
export const signedInSentence = (count: number): string =>
  count === 0 ? 'Signed in.' : `Signed in. ${plural(count, 'runtime')} can launch now.`;

export interface UsageBar {
  /** "5h", "Week". */
  readonly label: string;
  /** Whole percent used; `null` when nothing measured it. */
  readonly percent: number | null;
  /** "resets in 2h", or `null`. */
  readonly resets: string | null;
  /** Spent enough that the bar is drawn as a warning. */
  readonly high: boolean;
}

const bar = (label: string, window: LoginUsageWindow, nowMs: number): UsageBar => {
  const percent = window.usedPercent === undefined ? null : Math.min(100, Math.round(window.usedPercent));
  const left = timeUntil(window.resetsAt, nowMs);
  const resets = left === null ? null : left === 'now' ? 'resets now' : `resets in ${left}`;
  return { label, percent, resets, high: percent !== null && percent >= 80 };
};

/** The two windows, or `null` when neither was measured (then the page says so in words). */
export const usageBars = (login: LoginView, nowMs: number): readonly UsageBar[] | null => {
  const bars = [bar('5h', login.usage.fiveHour, nowMs), bar('Week', login.usage.weekly, nowMs)];
  return bars.every(candidate => candidate.percent === null) ? null : bars;
};

/** "Read 3 days ago": said once a reading is an hour old, because nobody reads the quota of a login that does no work. */
export const usageReadAgo = (at: string | undefined, nowMs: number): string | null => {
  const read = at === undefined ? Number.NaN : Date.parse(at);
  const hours = Number.isNaN(read) ? 0 : Math.floor((nowMs - read) / 3_600_000);
  if (hours < 1) return null;
  return `Read ${hours < 24 ? plural(hours, 'hour') : plural(Math.floor(hours / 24), 'day')} ago`;
};

/** One bar as a phrase whose direction cannot be misread. */
export const usageBarText = (usage: UsageBar): string =>
  usage.percent === null
    ? `${usage.label}: not measured yet`
    : `${usage.label}: ${String(usage.percent)}% used${usage.resets === null ? '' : ` · ${usage.resets}`}`;

/** One group of the Sign-ins tab: the logins of one CLI, or the ones that drive both. */
export interface LoginGroup {
  readonly scope: LoginScope | 'needs-sign-in' | 'needs-key';
  readonly title: string;
  readonly logins: readonly LoginView[];
}

/** A login waiting for the person: signed out, and not one they switched off themselves. */
const waits = (login: LoginView): boolean =>
  (login.status.word === 'needs_sign_in' || keyRefused(login)) && login.disabled === undefined;

/** A login that is a key: what it waits for is the key, there is nothing to sign in to. */
const isKey = (login: LoginView): boolean => login.store === 'environment';

/**
 * The Sign-ins tab's groups, each login listed ONCE: first the ones that need a sign-in, then those that need a key, then Claude Code, Codex, and
 * "Works with both" for the logins that drive both. An empty group is left out.
 */
export const loginGroups = (list: LoginList): readonly LoginGroup[] =>
  [
    {
      scope: 'needs-sign-in' as const,
      title: 'Needs sign-in',
      logins: list.logins.filter(login => waits(login) && !isKey(login)),
    },
    {
      scope: 'needs-key' as const,
      title: 'Needs a key',
      logins: list.logins.filter(login => waits(login) && isKey(login)),
    },
    ...([...HARNESSES, 'both'] as readonly LoginScope[]).map(scope => ({
      scope,
      title: scope === 'both' ? 'Works with both' : harnessName(scope),
      logins: list.logins.filter(login => !waits(login) && scopeOfHarnesses(loginHarnesses(login)) === scope),
    })),
  ].filter(group => group.logins.length > 0);

/** What each login is called here: the same words Runtimes and the first page say (`chipNames`), by login id. */
export const loginTitles = (list: LoginList): ReadonlyMap<string, string> => {
  const names = chipNames(list.logins);
  return new Map(list.logins.map((login, at) => [login.id as string, names[at] ?? login.id]));
};

/** Whether two logins of one harness share an email, so the tab explains the labels. */
export const hasSharedEmails = (list: LoginList): boolean =>
  list.logins.some(login => login.needsLabel) ||
  HARNESSES.some(harness => {
    const emails = list.logins
      .filter(login => loginHarnesses(login).includes(harness))
      .flatMap(login => (login.email === undefined ? [] : [login.email]));
    return new Set(emails).size !== emails.length;
  });

/** The words an environment login's Test button and answer use. */
export const testNote = (act: {
  readonly available: boolean;
  readonly note?: string;
  readonly reason?: string;
}): string => (act.available ? (act.note ?? '') : (act.reason ?? ''));

/** The inline consent a one-token Test asks for. */
export const TEST_CONSENT =
  'This provider has no free check, so the Test sends one message capped at one token — a fraction of a cent. Send it?';

/** One Test answer, as the line under the button. */
export const testResultLine = (result: {
  readonly ok: boolean;
  readonly spent: string;
  readonly message: string;
}): string =>
  result.ok
    ? `Test passed${result.spent === 'one-token' ? ' — one token spent' : ' — nothing spent'}.`
    : result.message;

const LOGIN_ID_LIMIT = 64;

const slug = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '');

/**
 * The CLI a login is written under when it is made from a provider for `tool`: the tool itself when this page signs in to
 * it, else the provider's own (the login file of a GitHub Copilot token is written under Codex's, and only Copilot spends it).
 */
export const loginKindOf = (tool: HarnessKind, preset: { readonly harness: HarnessKind }): HarnessKind =>
  HARNESSES.includes(tool) ? tool : preset.harness;

/** The id a new login gets: `<harness>-<label>`, or `<harness>-login`, with `-2`, `-3`… added until it is free. */
export function suggestLoginId(harness: HarnessKind, label: string | undefined, taken: ReadonlySet<string>): string {
  const base = `${harnessCommandWord(harness)}-${slug(label ?? '') || 'login'}`.slice(0, LOGIN_ID_LIMIT - 3);
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const candidate = `${base}-${String(n)}`;
    if (!taken.has(candidate)) return candidate;
  }
}
