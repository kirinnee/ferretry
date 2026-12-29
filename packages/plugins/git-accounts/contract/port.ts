import { definePort, defineEvent } from '@ferretry/kernel/contract';
import type { PictureRead } from '@ferretry/std';
import { GitAccountIdSchema, type GitAccount, type GitAccountId, type GitAccountKeys } from './wire.ts';
import type { GitPullEnqueue, GitPullMerge, MergedByPerson } from './merge.ts';
import { z } from 'zod';

/**
 * An account was removed (its token and record are gone). The id only, nothing else: a plugin that keeps anything for an
 * account (the PR cache) deletes it on this, because a reconnect of the same GitHub user reuses the same id.
 */
export const GitAccountDisconnected = defineEvent('git-accounts.removed', z.strictObject({ id: GitAccountIdSchema }));

/**
 * A call to the provider's API made WITH an account's token, by the daemon half, for another plugin's daemon half (the
 * SSH key registration, B3). The token is placed on the request and never comes back: the answer is the provider's
 * status and JSON body, and the method and path must pass `GITHUB_API_RULES`. Anything else is refused.
 */
export interface GitApiCall {
  readonly method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  /** An absolute API path such as `/user/keys` or `/graphql`; a plain query (`?per_page=100&page=2`) may follow it. */
  readonly path: string;
  readonly body?: unknown;
  /** A conditional GET: the `ETag` of the last answer. An unchanged resource answers 304 with no body. */
  readonly ifNoneMatch?: string;
}
/** The response headers handed on (never `Set-Cookie`, never anything that could carry a token). */
export interface GitApiHeaders {
  readonly etag?: string;
  /** Pagination: `<https://api.github.com/…?page=2>; rel="next", …`. */
  readonly link?: string;
  readonly rateLimitRemaining?: string;
  readonly rateLimitReset?: string;
  /** `Retry-After`: seconds, or an HTTP date, GitHub asks a caller to wait (a secondary limit, a 429, a 503). */
  readonly retryAfter?: string;
  /** The scopes the token really carries (`X-OAuth-Scopes`). */
  readonly oauthScopes?: string;
}
export interface GitApiAnswer {
  readonly status: number;
  /** The provider's JSON; `undefined` for a 304 or a 204. */
  readonly body: unknown;
  readonly headers: GitApiHeaders;
}

/** A job of a GitHub Actions run, named by repository and job id. */
export interface GitJobRef {
  readonly owner: string;
  readonly repo: string;
  readonly jobId: number;
}
/** A job's log as plain text: the LAST `maxBytes` of it, and whether the front was cut. */
export interface GitJobLog {
  readonly text: string;
  readonly truncated: boolean;
  /** How many bytes were read from the provider (all of the log unless it ran past the seam's own ceiling). */
  readonly totalBytes: number;
  /**
   * True when the read stopped at the seam's ceiling before GitHub's last byte: `text` is then the last part of what
   * could be read, not the log's end (a failure at the very end is missing). Never a claim that the log ended.
   */
  readonly endMissing: boolean;
}
/** What a job log may be at most, whatever a caller asks (the seam keeps the tail). */
export const GIT_JOB_LOG_MAX_BYTES = 8 * 1024 * 1024;
export const GIT_JOB_LOG_DEFAULT_BYTES = 2 * 1024 * 1024;
/**
 * Where GitHub keeps a job's log: the logs endpoint answers 302 to a short-lived signed address on one of these hosts.
 * The token is NEVER sent there (the address is the credential). A host suffix is a whole label: `x.blob.core.windows.net`.
 */
export const GIT_JOB_LOG_HOSTS = ['*.actions.githubusercontent.com', '*.blob.core.windows.net'] as const;

/** One file of a repository at one commit, named by its parts: the address is built by the seam. */
export interface GitFileRef {
  readonly owner: string;
  readonly repo: string;
  /** The file's path in the repository, as it is written there. */
  readonly path: string;
  /** The full commit id, never a branch. */
  readonly commit: string;
}
/** A picture file's bytes, or why there are none to draw (`@ferretry/std` says what a picture is). */
export type GitPicture =
  | (Extract<PictureRead, { readonly kind: 'picture' }> & { readonly bytes: Uint8Array })
  | Exclude<PictureRead, { readonly kind: 'picture' }>
  /** Over `MAX_PICTURE_BYTES`: the reading stopped there. */
  | { readonly kind: 'too_large' }
  | { readonly kind: 'absent' };

declare const PASS: unique symbol;
/** What a yes at Ask me is worth: an object only Git accounts makes and knows again. One built anywhere else opens nothing. */
export interface GitRunPass {
  readonly [PASS]: true;
}

/** One `gh` run with an account's token in the child's environment. The token is never an argument or an answer. */
export interface GitRunSpec {
  /** The program; `gh` only (the declared spawn). */
  readonly program: 'gh';
  readonly args: readonly string[];
  /**
   * Whether a FERRET asked. The rows of the GitHub table (what a person chose to allow) bind ferrets only: the person's own `fy gh` keeps
   * the start values. Required: a caller that does not say is a caller that does not compile, never one that is let through.
   */
  readonly forFerret: boolean;
  /** A yes of the person to this very command (`AskPasses`): it opens rows that stand at Ask me, once. Never taken from a request. */
  readonly pass?: GitRunPass;
  /** Milliseconds; default 60 s, at most 5 min. */
  readonly timeoutMs?: number;
}
export interface GitRunResult {
  readonly exitCode: number | null;
  /** Both streams, with every occurrence of the token replaced by `[redacted]`. */
  readonly stdout: string;
  readonly stderr: string;
}

/** What other plugins may ask. There is no method that returns a token, and adding one would delete the feature. */
export interface GitAccountsApi {
  list(): Promise<readonly GitAccount[]>;
  /** The provider's API on an account's behalf, over a fixed set of paths. */
  api(account: GitAccountId, call: GitApiCall): Promise<GitApiAnswer>;
  /**
   * A job's log as text. The token goes to `api.github.com` only; GitHub answers with ONE redirect to a signed blob
   * address (`GIT_JOB_LOG_HOSTS`, `https:` only), which is fetched WITHOUT the token or any cookie. Only the last
   * `maxBytes` (default 2 MiB, at most 8 MiB) are kept. A second redirect, another host or `http:` is refused.
   */
  jobLog(account: GitAccountId, job: GitJobRef, options?: { readonly maxBytes?: number }): Promise<GitJobLog>;
  /**
   * One PICTURE of a repository at one commit, read as raw bytes (`api()` hands on checked JSON, which no picture passes). Only what its own
   * first bytes say is one of the five kinds of picture leaves: any other file is `unknown`, so no text of a repository is read out here.
   */
  picture(account: GitAccountId, file: GitFileRef): Promise<GitPicture>;
  /**
   * Merges ONE pull request as the account: `PUT /repos/{owner}/{name}/pulls/{number}/merge` and no other PUT (`api()`
   * has none, on purpose). The caller has already decided the merge may happen: consent is the caller's to check, and
   * the person's merge route is the only caller outside Git accounts' own `gh`. `sha` pins the head that was shown.
   */
  mergePull(account: GitAccountId, merge: GitPullMerge): Promise<GitApiAnswer>;
  /**
   * Joins a pull request to its repository's merge queue as the account: the one `enqueuePullRequest` GraphQL mutation,
   * built here with fixed text (`api()` refuses every merging mutation). The answer is GitHub's own GraphQL body: a
   * `200` with `errors` is a refusal. Consent is the caller's to check, as it is for `mergePull`.
   */
  enqueuePull(account: GitAccountId, enqueue: GitPullEnqueue): Promise<GitApiAnswer>;
  /**
   * Whether the rounds passed this head of a pull request (the judge's pass every ferret's merge needs); `undefined`: nobody can say here.
   * Never rejects.
   */
  mergeReviewed(pull: Omit<MergedByPerson, 'ferret'>): Promise<boolean | undefined>;
  /**
   * The person merged it by their own press: an open question about the same pull request closes, a ferret that waits on it hears that it is
   * merged, and so does the ferret that showed the card, each once. A stopped ferret is not started by it. Never rejects.
   */
  mergedByPerson(merged: MergedByPerson): Promise<void>;
  /**
   * GitHub says it is merged and no press here did it: an open question about it closes as no longer needed (never as the person's yes), and the
   * ferret that asked hears so, once. After {@link mergedByPerson} it does nothing. Never rejects.
   */
  mergedAtGithub(merged: Omit<MergedByPerson, 'ferret'>): Promise<void>;
  /**
   * Runs `gh` as the account: the daemon puts the token in THAT child's environment (`GH_TOKEN`), sealed from the
   * host's own variables, and returns the child's scrubbed output. The use-never-read seam: there is no getter.
   */
  run(account: GitAccountId, spec: GitRunSpec): Promise<GitRunResult>;
  /** Records the public halves of the keys registered for an account (so removing the account deletes them too). */
  recordKeys(account: GitAccountId, keys: GitAccountKeys): Promise<void>;
  /**
   * The ssh-agent socket that holds the key Ferretry made for this PROJECT on this account, started on first ask with the key
   * loaded. `undefined` when there is no such key. A path is not a secret: whoever can open the socket can ask it to sign or
   * to authenticate, never to hand the key over.
   */
  agentSocket(account: GitAccountId, project: string): Promise<string | undefined>;
  /** A `known_hosts` file pinning GitHub's published host keys (`GITHUB_HOST_KEYS`), for `UserKnownHostsFile`. */
  knownHostsFile(): Promise<string>;
  /**
   * Additive (Loops' watches that start without a yes): what the person chose, in the GitHub table, for ferrets READING repositories (the row `read`, the one
   * that also lets `gh pr checks` go) at THIS moment, read from the file in effect and never cached: `on` (no question), `ask`, `off`, or `unknown` when it cannot be
   * read. Names no repository and holds no value that is secret. Never throws.
   */
  lookSetting?(): Promise<'on' | 'ask' | 'off' | 'unknown'>;
}
export const GitAccountsPort = definePort<GitAccountsApi>('git-accounts');

/**
 * What `api()` forwards, by method. REST reads and writes on `api.github.com` and the one GraphQL endpoint; a `DELETE`
 * only for the kinds of registered key and one repository webhook by number (so no plugin can delete a repository or a branch through here). Whoever
 * holds the seam acts with `repo` scope, so only a daemon half that needs it should `use` this plugin.
 */
const REST = /^\/(?!graphql(?:\/|$))[A-Za-z0-9._~!$&'()*+,;=:@%/-]+$/u;
export const GITHUB_API_RULES = {
  GET: [REST],
  POST: [REST, /^\/graphql$/u],
  PATCH: [REST],
  DELETE: [
    /^\/user\/keys\/[0-9]{1,20}$/u,
    /^\/user\/ssh_signing_keys\/[0-9]{1,20}$/u,
    /^\/user\/gpg_keys\/[0-9]{1,20}$/u,
    // P16: a repository's own webhook, by number, so a hook Ferretry made can be removed (nothing else of a repository).
    /^\/repos\/[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}\/hooks\/[0-9]{1,20}$/u,
  ],
} as const satisfies Record<GitApiCall['method'], readonly RegExp[]>;

/** A plain query string after the path: plain characters only, bounded. */
export const GITHUB_API_QUERY = /^\?[A-Za-z0-9._~!$&'()*+,;=:@%/?-]{1,1024}$/u;
