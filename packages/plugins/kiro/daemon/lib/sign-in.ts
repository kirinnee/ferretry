import type { HarnessConfig } from '../../contract/index.ts';

/** What a start says when Kiro has no sign-in of either kind, or `kiro-cli whoami` says no: one plain sentence, so nothing starts to print "Not logged in". */
export const KIRO_NO_SIGN_IN =
  'Kiro is not signed in on this computer. Press "Sign in to Kiro" in Settings, Logins, Add login, then start again';

/** Own accounts were measured on Linux only: on another computer Kiro has the one sign-in of the computer. */
export const KIRO_OWN_ACCOUNTS_LINUX_ONLY =
  'On this computer Kiro has one sign-in for the whole computer: accounts of their own work on Linux only for now. Choose this computer’s sign-in at the runtime';

/** The setting is on while the person still confirms the code; a start in those minutes would say "not signed in". */
export const KIRO_SIGN_IN_RUNS =
  'A sign-in to Kiro is under way. Finish it, or press "Start over" on it, then start again';

/** Kiro spends a browser sign-in before a key, without a word: a folder nobody can look into may hold one. */
export const KIRO_KEY_UNCHECKED =
  'The folder of this Kiro ferret could not be checked for a browser sign-in, which Kiro would use before the key, so it was not started. Start a new ferret on this runtime';

/** Where Linux kiro-cli keeps its sign-in below the owner’s home when no `hostDataHome` says otherwise (the XDG default). */
const DEFAULT_DATA_HOME = '.local/share';

/**
 * The folder a ferret’s `XDG_DATA_HOME` is pointed at so kiro-cli finds the owner’s own sign-in in it: only for
 * `signIn: host`, `undefined` for an API-key ferret (which keeps its private data folder).
 */
export function hostDataHomeOf(config: HarnessConfig, ownerHome: string): string | undefined {
  return config.signIn === 'host' ? signInDataHomeOf(config, ownerHome) : undefined;
}

/** Where this computer's own sign-in is kept, whatever ferrets spend now: a sign-in is made, and looked for, there. */
export function signInDataHomeOf(config: HarnessConfig, ownerHome: string): string {
  return config.hostDataHome ?? `${ownerHome.replace(/\/$/u, '')}/${DEFAULT_DATA_HOME}`;
}
