/**
 * What of a profile is not used beside its login, said where the person stands: on the runtime's page, at its start and once on the
 * agenda. Else a gateway that worked yesterday stops without a word. Names only, never a value.
 */
import type { LoginPlace } from '@ferretry/plugin-logins/contract';

/** Claude Code asks about this key and has a switch for it, and with the key off the account goes out in its place. */
const ASKED_KEY = 'ANTHROPIC_API_KEY';

/** Whether that key is among the names that are left out. */
export const leavesKey = (leftOut: readonly string[]): boolean => leftOut.includes(ASKED_KEY);

/**
 * What keeps the gateway working. MEASURED on Claude Code 2.1.358: `ANTHROPIC_API_KEY` goes out as `x-api-key`, `ANTHROPIC_AUTH_TOKEN` as
 * `authorization`, and what `apiKeyHelper` prints as both.
 */
export const KEEP_THE_KEY =
  'To use the gateway with this key, change the name of the key there to ANTHROPIC_AUTH_TOKEN. If the gateway then refuses it, let apiKeyHelper print the key instead.';

/** The flag brings a whole settings document, which nobody reads apart: all of it goes, a theme and a hook, too. */
const SETTINGS_FLAG = '--settings';

/** Names in a sentence: `a, b and c`. */
export function listedNames(leftOut: readonly string[]): string {
  const names = leftOut.map(name => (name === SETTINGS_FLAG ? '--settings (everything in it)' : name));
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/** Whether an address or a key is among them, and not only that flag. */
export const leavesGateway = (leftOut: readonly string[]): boolean => leftOut.some(name => name !== SETTINGS_FLAG);

/** One runtime, for {@link notUsedSentence}. */
export interface ProfileOnLogin {
  readonly profile: string;
  readonly login: string;
  readonly beside?: { readonly place: LoginPlace; readonly leftOut: readonly string[] } | undefined;
}

/**
 * What is not used, why, and what to do. Nothing for a runtime whose whole profile counts, and for a login with an address of its own:
 * there somebody chose where it goes, and the page says it.
 */
export function notUsedSentence({ profile, login, beside }: ProfileOnLogin): string | undefined {
  if (beside === undefined || beside.leftOut.length === 0 || beside.place === 'own-address') return undefined;
  const { leftOut } = beside;
  if (leavesKey(leftOut))
    return `The profile "${profile}" has ${ASKED_KEY} and the address of a gateway. They are not used: Claude Code can send the account of this login in place of that key, and an account goes to its maker only. ${KEEP_THE_KEY}`;
  return `Of the profile "${profile}" ${listedNames(leftOut)} ${leftOut.length === 1 ? 'is' : 'are'} not used: the login "${login}" is for an account, and an account goes to its maker only. To use a gateway with it, open Settings › Logins › ${login} and put the address of the gateway into Address.`;
}
