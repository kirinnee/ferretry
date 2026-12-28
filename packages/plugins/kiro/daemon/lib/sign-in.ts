import type { HarnessConfig } from '../../contract/index.ts';

/** What a start says when Kiro has no sign-in of either kind, or `kiro-cli whoami` says no: one plain sentence, so nothing starts to print "Not logged in". */
export const KIRO_NO_SIGN_IN =
  'Kiro is not signed in on this computer. Press "Sign in to Kiro" in Settings, Logins, Add login, then start again';

/** `signIn: host` holds no login record, so a start that names one is a mistake. */
export const KIRO_HOST_TAKES_NO_LOGIN =
  'Kiro uses this computer’s sign-in now. Start it from its own runtime, or press "Use a key instead" in Settings, Logins, Add login';

/** The setting is on while the person still confirms the code; a start in those minutes would say "not signed in". */
export const KIRO_SIGN_IN_RUNS =
  'A sign-in to Kiro is under way. Finish it, or press "Start over" on it, then start again';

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
