/**
 * HOW A LOGIN IS NAMED to the owner, in one place: Logins' first-page cards and Usage's "paused by your limit" line say the same
 * name. The harness or provider ("Claude", "DeepSeek"), with the owner's own label after it when there is one ("Codex · sam"; an
 * environment login's label replaces the provider). Never an email.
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

/** "Claude", "ChatGPT", "DeepSeek": the account or provider a login is for (an environment login says its preset). */
const baseName = (login: NameableLogin): string =>
  login.store === 'environment'
    ? (login.environment?.preset?.label ?? 'API key')
    : (harnessWords(login.harness)?.account ?? login.harness);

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
