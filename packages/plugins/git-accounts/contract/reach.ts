/**
 * "Which of my connected accounts may use these repositories?" (setup page 7/8), asked THROUGH THE PORT by Projects alone, inside a
 * person's call, about owner/name pairs Projects itself has just scanned from a folder (never names a page sent). It only READS (the held list
 * first, else one GitHub read per account, one after the other, at most `MAX_REACH_ACCOUNTS` accounts and `MAX_REACH_REPOSITORIES` repositories),
 * and answers FOUR words per account and repository, nothing else: `push` (GitHub's own `permissions.push` says so), `read` (can only read:
 * suggested last), `none` (404: GitHub does not tell hidden from missing, neither do we), `unknown` (signed out, limit used up, 403, no answer,
 * a host other than github.com: never "no"). Never a token, an address or a remote.
 */
export const MAX_REACH_REPOSITORIES = 20;
export const MAX_REACH_ACCOUNTS = 5;

export const REACH_WORDS = ['push', 'read', 'none', 'unknown'] as const;
export type Reach = (typeof REACH_WORDS)[number];

/** One repository asked about: GitHub's owner and name as `remoteRepository` read them (a token in a remote never gets this far). */
export interface ReachRepository {
  readonly owner: string;
  readonly name: string;
}

export interface ReachAccount {
  readonly id: string;
  readonly login: string;
  /** In the order asked. */
  readonly reach: readonly Reach[];
}

export interface ReachAnswer {
  /** In the order of the accounts list, at most `MAX_REACH_ACCOUNTS`. */
  readonly accounts: readonly ReachAccount[];
  /** When a limit was used up: the instant GitHub says it is back, so the page can say so. */
  readonly limitUntil?: string;
}
