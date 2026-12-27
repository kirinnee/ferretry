/**
 * HOW A LOGIN IS NAMED, in one place, by TWO names that never swap:
 *
 *   - THE PLAIN NAME ({@link chipNames}): the harness or provider ("Claude", "DeepSeek"), with the owner's own label after it when
 *     there is one ("Codex · sam"; an environment login's label replaces the provider). NEVER an email, and it cannot be: it takes a
 *     {@link NameableLogin}, which has no email field. Notices, prompts, the Warden's words, logs, the security log, catalogs and
 *     bug reports say only this one.
 *   - THE SCREEN NAME ({@link screenNames}): the email where the login has one, else the plain name. Only an app screen and `fy` of
 *     a person use it, and only a person on a full device is sent the email at all (the daemon leaves the field out of every other
 *     answer), so a screen asked for the screen name of a login it was not told the email of shows the plain name.
 *
 * The plain name was once the only one because a raw email crowded a chip (owner, batch 5, B5-20); now the email is the name where a
 * person reads it (owner, Dec 26), and the plain name is what is left for everything a ferret or a file can read.
 *
 * A Codex sign-in is called by its ACCOUNT, "ChatGPT" ("ChatGPT · sam"), not by the tool: the owner signs in to an account, and
 * `harness-words.ts` still says "Codex" where the tool is meant.
 */
import { harnessWords } from './harness-words.ts';
import type { LoginView } from './wire.ts';

/**
 * What a login's name is made of, and nothing else: so a caller that holds only a loose copy of a login (or a stand-in for one whose
 * row was not read) names it the same way, with no second copy of the rule.
 */
export interface NameableLogin {
  readonly harness: string;
  readonly store: LoginView['store'];
  readonly label?: string | undefined;
  readonly environment?: { readonly preset?: { readonly label: string } | undefined } | undefined;
}

/** What a program's allowance is called where Logins has no words for the account: the program itself. */
const PLAN_WORDS: Readonly<Record<string, string>> = {
  antigravity: 'Antigravity',
  kiro: 'Kiro',
  'github-copilot': 'Copilot',
  copilot: 'Copilot',
  opencode: 'OpenCode',
};
export const planOfHarness = (harness: string): string => PLAN_WORDS[harness] ?? harness;

/** "Claude", "ChatGPT", "DeepSeek": the account or provider a login is for (an environment login says its preset). */
const baseName = (login: NameableLogin): string =>
  login.store === 'environment'
    ? (login.environment?.preset?.label ?? 'API key')
    : (harnessWords(login.harness)?.account ?? planOfHarness(login.harness));

/** A login as a screen names it: what {@link chipNames} reads, and the email where the daemon sent one. */
export interface ScreenNameable extends NameableLogin {
  readonly email?: string | undefined;
}

/** What a screen calls a login, and the small words beside it. */
export interface ScreenName {
  /** The email where there is one, else the plain name. */
  readonly name: string;
  /** The word the person gave it, small beside the email; absent when there is none, or when it is the second tag. */
  readonly own?: string;
  /** A quiet second tag for two logins of one program with one email (two organisations): their label, else their number. */
  readonly also?: string;
}

/** A screen name in one line, where a line is all there is room for: "ada@studio.example · Studio Co". */
export const screenTitle = (name: ScreenName): string =>
  [name.name, name.own, name.also].filter((part): part is string => part !== undefined).join(' · ');

/**
 * The screen names of a list of logins, in the same order. Two logins of one program with one email are told apart by a quiet second
 * tag (the person's label, else "2", "3"); one with a label of its own and an email keeps it small beside the email.
 */
export function screenNames(logins: readonly ScreenNameable[]): readonly ScreenName[] {
  const plain = chipNames(logins);
  const twins = new Map<string, number>();
  for (const login of logins) {
    if (login.email !== undefined)
      twins.set(`${login.harness}\n${login.email}`, (twins.get(`${login.harness}\n${login.email}`) ?? 0) + 1);
  }
  const seen = new Map<string, number>();
  return logins.map((login, index): ScreenName => {
    const email = login.email;
    if (email === undefined) return { name: plain[index] ?? login.harness };
    const key = `${login.harness}\n${email}`;
    if ((twins.get(key) ?? 0) < 2) return { name: email, ...(login.label === undefined ? {} : { own: login.label }) };
    const nth = (seen.get(key) ?? 0) + 1;
    seen.set(key, nth);
    return { name: email, also: login.label ?? String(nth) };
  });
}

/**
 * Short names for a list of logins, in the same order. Two logins that would read the same get a number, so one is never
 * mistaken for its neighbour.
 */
export function chipNames(logins: readonly NameableLogin[]): readonly string[] {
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

// What is left, all logins together: its functions and types reach the world through the contract this file already exports.
export * from './quota-together.ts';
export * from './quota-check.ts';
