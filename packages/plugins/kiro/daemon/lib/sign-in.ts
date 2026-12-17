import type { HarnessConfig } from '../../contract/index.ts';

/** What a start says when Kiro has no sign-in of either kind: one plain sentence, so nothing starts to print "Not logged in". */
export const KIRO_NO_SIGN_IN =
  'Kiro needs a sign-in: choose a Kiro API-key login for it, or sign in once on this machine with `kiro-cli login` and set `signIn: host` in harness-kiro.yaml';

/** `signIn: host` and `kiro-cli whoami` (asked with the ferret’s own isolation) says no. Fixed: the account it names is never quoted. */
export const KIRO_HOST_SIGNED_OUT =
  'Kiro is not signed in on this machine: sign in once with `kiro-cli login` in a terminal (Ferretry never drives that sign-in), then start again';

/** `signIn: host` holds no login record, so a start that names one is a mistake. */
export const KIRO_HOST_TAKES_NO_LOGIN = 'Kiro uses this machine’s own sign-in; start it from its runtime, not a login';

/** Where Linux kiro-cli keeps its sign-in below the owner’s home when no `hostDataHome` says otherwise (the XDG default). */
const DEFAULT_DATA_HOME = '.local/share';

/**
 * The folder a ferret’s `XDG_DATA_HOME` is pointed at so kiro-cli finds the owner’s own sign-in in it: only for
 * `signIn: host`, `undefined` for an API-key ferret (which keeps its private data folder).
 */
export function hostDataHomeOf(config: HarnessConfig, ownerHome: string): string | undefined {
  if (config.signIn !== 'host') return undefined;
  return config.hostDataHome ?? `${ownerHome.replace(/\/$/u, '')}/${DEFAULT_DATA_HOME}`;
}
