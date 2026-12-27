/**
 * "Which of my connected accounts may use these repositories?" (setup page 7/8), asked THROUGH THE PORT by Projects alone, inside a
 * person's call, about owner/name pairs Projects itself has just scanned from a folder (never names a page sent). It only READS (the held list
 * first, else one GitHub read per account, one after the other, at most `MAX_REACH_ACCOUNTS` accounts and `MAX_REACH_REPOSITORIES` repositories),
 * and answers FOUR words per account and repository, nothing else: `push` (GitHub's own `permissions.push` says so), `read` (can only read:
 * suggested last), `none` (404: GitHub does not tell hidden from missing, neither do we), `unknown` (signed out, limit used up, 403, no answer,
 * a host other than github.com: never "no"). Never a token, an address or a remote. The cause of an `unknown` rides beside the ACCOUNT.
 * THE ANSWER HAS EXACTLY AS MANY WORDS AS WERE ASKED, AT THE SAME PLACES: a double is asked of GitHub once and gets the same word twice; a name
 * that does not fit the pattern is `unknown` at its place. Nothing is ever dropped from the answer, so no word moves to another repository.
 * Handed to PROJECTS ALONE (the way a file reader is handed to its one needer); a call a ferret made never gets here. `reach` checks owner and
 * name again by its own pattern and asks each distinct pair once. An implementation that is absent means every account is `unknown`, never `none`.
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

/** Why an account's word is `unknown`. */
export type ReachCause = 'signed-out' | 'limit' | 'unreachable' | 'forbidden';

export interface ReachAccount {
  readonly id: string;
  readonly login: string;
  /** Beside the account: set when any of its words is `unknown` for a known reason. */
  readonly cause?: ReachCause;
  /** In the order asked, one word for each repository asked (same length, same places). */
  readonly reach: readonly Reach[];
}

export interface ReachAnswer {
  /** The owner's login first, then the order of the accounts list; at most `MAX_REACH_ACCOUNTS`. */
  readonly accounts: readonly ReachAccount[];
  /** When a limit was used up: the instant GitHub says it is back, so the page can say so. */
  readonly limitUntil?: string;
  /** Connected accounts that were not asked (beyond the 5). */
  readonly notAsked: number;
}
