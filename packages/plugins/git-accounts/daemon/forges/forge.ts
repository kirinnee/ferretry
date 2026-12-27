/**
 * What differs from one Git host to the next, and nothing else. The device flow, the account service, the key
 * services and the launch environment ask a `Forge` for every address, rule and spelling that is a host's own, so
 * adding a provider is one more file beside `github.ts` and an entry in `index.ts`. GitHub is the only one today.
 *
 * Pure data and total functions: no network, no state, no secret. A forge never sees a token.
 */
import type { GitAccount, GitAccountsConfig, GitApiCall, GitKeyFormat, GitProvider } from '../../contract/index.ts';

/** Who a host says is signed in, read from its "who am I" answer. */
interface ForgeUser {
  readonly hostUserId: string;
  readonly login: string;
  readonly name?: string;
  readonly avatarUrl?: string;
}

/** The endpoints a registered key lives at, relative to `apiBase`. */
interface ForgeKeyPaths {
  /** SSH authentication keys. */
  readonly auth: string;
  /** SSH signing keys. */
  readonly signing: string;
  /** OpenPGP signing keys. */
  readonly gpg: string;
}

export interface Forge {
  readonly provider: GitProvider;
  /** The name a person knows it by, for sentences (`GitHub`). */
  readonly label: string;
  /** The host name an account of this forge signs in to (`github.com`). */
  readonly host: string;
  /** Every host user id this forge can produce (its "who am I" answer), so an id of any other shape is nobody's. */
  readonly hostUserIdPattern: RegExp;
  /** The OAuth device sign-in. */
  readonly deviceCodeUrl: string;
  readonly accessTokenUrl: string;
  /** The only host the verification address a sign-in names may be on. */
  readonly verificationHost: string;
  /** "Who am I", answered for a bearer token. */
  readonly userUrl: string;
  /** Where the API lives, no trailing slash. */
  readonly apiBase: string;
  /** Which API calls an account may make, by method, and which query strings. */
  readonly apiRules: Readonly<Record<GitApiCall['method'], readonly RegExp[]>>;
  readonly apiQuery: RegExp;
  readonly keyPaths: ForgeKeyPaths;
  /** Where a person ends the OAuth app's access to their account. Shown, never opened for them. */
  readonly revokeUrl: string;
  /** The OAuth app's client id, from this machine's settings (empty when unset). */
  clientId(config: GitAccountsConfig): string;
  /** Connecting with a personal access token instead of the sign-in (every forge has one today; make this optional only with a second forge that has none, with its refusal and test). */
  readonly personalToken: {
    /** A sentence refusing a typed value that is not this host's kind of token, or undefined when it fits. */
    refuseKind(typed: string): string | undefined;
    /** Which scopes the account needs that the token's own list does not cover. */
    missingScopes(granted: readonly string[]): readonly string[];
    /** The scopes a token carries, from its "who am I" answer's header; undefined when the host sent none (not a classic token). */
    grantedScopes(header: string | undefined): readonly string[] | undefined;
  };
  /** The scopes a sign-in asks for. */
  scopes(signingFormat: GitKeyFormat, webhooks?: boolean): readonly string[];
  /** The "who am I" answer's body, or `undefined` when it is not one. */
  parseUser(body: unknown): ForgeUser | undefined;
  /** The text of a `known_hosts` file pinning this host's SSH keys. */
  knownHosts(): string;
  /** The commit address the host counts as the account's own. */
  noreplyEmail(account: GitAccount): string;
  /** The ssh address of a repository, built from owner and name alone (never taken from a page): both are GitHub's allowed letters. */
  sshAddress(owner: string, name: string): string;
  /** A git `url.<ssh>.insteadOf` pair: reaching `https` addresses of this host over SSH. */
  readonly insteadOf: { readonly ssh: string; readonly https: string };
}
