/**
 * WHICH REFS A FERRET'S PUSH MAY NOT CHANGE BY ITSELF (owner Q4, D18). A push that changes the default branch IS a merge with
 * no pull request: no task and no topic, so no topic grant covers it and the owner is asked about that push.
 *
 * The SSH helper sees the repository a push goes to, never the branches in it; the pushed refs travel inside git's own
 * stream. So the daemon names the refs here and the helper (`cli/adapters/ssh.ts`) reads the command list git sends first,
 * and for a named ref asks the daemon (`ssh/ask`) before ssh sends a byte.
 */
import { milliseconds } from '@ferretry/std';
import type { GitAccount, GitApiAnswer, GitApiCall } from '../../../contract/index.ts';

/** A branch name worth putting in a protected ref: no NUL, no whitespace, a bounded length (GitHub's own bound is 255). */
const USABLE = /^[^\0\s]{1,250}$/u;

/** How long a push waits for GitHub to name the default branch before it is refused (the API's own wait is a minute). */
export const DEFAULT_BRANCH_TIMEOUT_MS = 3_000;
/** How long one answer is kept per repository for a read that does not ask for `fresh` (a push always does). */
export const DEFAULT_BRANCH_TTL_MS = 3 * 60_000;
/** The answers that will not change by asking again: the sign-in is not accepted (401), or the repository is not shown to the account (403, 404). */
const PERMANENT_STATUS: ReadonlySet<number> = new Set([401, 403, 404]);
/** The most repositories remembered at once; the oldest answer goes first. */
const MAX_REMEMBERED = 256;

/**
 * GitHub said no to reading the repository, and asking again in a moment will not change that. TWO different words, because only
 * the first is a sign-in: a 401 is "the account's sign-in is not accepted" (signing in again helps); a 403 or 404 is "GitHub does not
 * show this repository to this account" (another owner's private repository, an organization that has not allowed Ferretry, a
 * missing scope): signing in again never changes it, so the sentence never tells the person to.
 */
export const UNREAD_SIGNED_OUT = Object.freeze({ unread: 'signed-out' as const });
export const UNREAD_NOT_SHOWN = Object.freeze({ unread: 'not-shown' as const });
type UnreadForGood = typeof UNREAD_SIGNED_OUT | typeof UNREAD_NOT_SHOWN;

/** What a read of the default branch gives: its name, nothing yet (a failure that may pass), or a refusal that will not. */
export type DefaultBranchRead = string | undefined | UnreadForGood;

export interface DefaultBranchDeps {
  readonly defaultBranch: (
    account: GitAccount['id'],
    repository: string,
    options?: DefaultBranchReadOptions,
  ) => Promise<DefaultBranchRead>;
}

/** `fresh`: ask GitHub now; a kept answer, however young, is not good enough. */
export interface DefaultBranchReadOptions {
  readonly fresh?: boolean;
}

/**
 * What a push may not change by itself: these refs, or "cannot say yet" (the push may then only CREATE branches: a new
 * branch cannot be the one that is the default). `why` says whether asking again may help ('later') or not, and then why not.
 */
export type DefaultBranchRefs =
  | { readonly kind: 'protect'; readonly refs: readonly string[] }
  | { readonly kind: 'unknown'; readonly why: 'later' | 'signed-out' | 'not-shown' };

/**
 * The refs this push may not change by itself. Never throws: a failure to read the default branch is `unknown`, which the
 * check turns into "create branches only" (a push that changes an existing branch fails closed while GitHub cannot be asked;
 * guessing main/master/trunk/develop left a repository with another default open).
 */
export async function defaultBranchRefs(
  deps: DefaultBranchDeps,
  account: GitAccount['id'],
  repository: string,
): Promise<DefaultBranchRefs> {
  // A push may update or delete an existing ref, and the daemon cannot tell which before the helper reads the pushed refs,
  // so the answer is read from GitHub at this moment: a kept one still protects the branch that WAS the default after a rename.
  const named = await deps.defaultBranch(account, repository, { fresh: true }).catch(() => undefined);
  if (named === UNREAD_SIGNED_OUT) return { kind: 'unknown', why: 'signed-out' };
  if (named === UNREAD_NOT_SHOWN) return { kind: 'unknown', why: 'not-shown' };
  if (typeof named !== 'string' || !USABLE.test(named)) return { kind: 'unknown', why: 'later' };
  return { kind: 'protect', refs: [`refs/heads/${named}`] };
}

export interface DefaultBranchReaderDeps {
  /** `GitAccountsApi.api` (the daemon's own GitHub seam). */
  readonly api: (account: GitAccount['id'], call: GitApiCall) => Promise<GitApiAnswer>;
  readonly nowMs: () => number;
  /** Resolves after `ms`; a timer, never a read. */
  readonly sleep: (ms: number) => Promise<void>;
  readonly timeoutMs?: number;
  readonly ttlMs?: number;
}

/**
 * The repository's default branch as GitHub says it, quickly: a read that outlasts `timeoutMs` is "cannot say", and a good
 * answer is kept for `ttlMs` per account and repository. Only an answer GitHub gave is kept; a failure is asked again next
 * push. Simultaneous pushes to one repository share one read. A kept answer protects the branch that WAS the default at
 * the last read; a read that asks for `fresh` skips it (and still refreshes it), because a renamed default is only
 * protected by the new name.
 */
export class DefaultBranchReader {
  readonly #kept = new Map<string, { readonly branch: string; readonly until: number }>();
  readonly #reading = new Map<string, Promise<DefaultBranchRead>>();

  constructor(private readonly deps: DefaultBranchReaderDeps) {}

  read = async (
    account: GitAccount['id'],
    repository: string,
    options: DefaultBranchReadOptions = {},
  ): Promise<DefaultBranchRead> => {
    const key = `${account}\0${repository.toLowerCase()}`;
    const now = this.deps.nowMs();
    const kept = this.#kept.get(key);
    if (options.fresh !== true && kept !== undefined && kept.until > now) return kept.branch;
    const running = this.#reading.get(key);
    if (running !== undefined) return await running;
    const asked = this.#ask(account, repository)
      .then(branch => {
        if (typeof branch === 'string') this.#remember(key, branch);
        return branch;
      })
      .finally(() => this.#reading.delete(key));
    this.#reading.set(key, asked);
    return await asked;
  };

  async #ask(account: GitAccount['id'], repository: string): Promise<DefaultBranchRead> {
    const timeout = this.deps.sleep(this.deps.timeoutMs ?? DEFAULT_BRANCH_TIMEOUT_MS).then(() => undefined);
    const answer = this.deps.api(account, { method: 'GET', path: `/repos/${repository}` }).then(
      done => {
        const branch = (done.body as { default_branch?: unknown } | null)?.default_branch;
        // A 403 that GitHub says is its rate limit is a "later", not "this repository is not shown to this account".
        const rateLimited =
          done.status === 403 && (done.headers.rateLimitRemaining === '0' || done.headers.retryAfter !== undefined);
        if (PERMANENT_STATUS.has(done.status) && !rateLimited)
          return done.status === 401 ? UNREAD_SIGNED_OUT : UNREAD_NOT_SHOWN;
        return done.status === 200 && typeof branch === 'string' && USABLE.test(branch) ? branch : undefined;
      },
      () => undefined,
    );
    return await Promise.race([answer, timeout]);
  }

  #remember(key: string, branch: string): void {
    const now = this.deps.nowMs();
    for (const [each, value] of this.#kept) if (value.until <= now) this.#kept.delete(each);
    while (this.#kept.size >= MAX_REMEMBERED) {
      const oldest = this.#kept.keys().next();
      if (oldest.done === true) break;
      this.#kept.delete(oldest.value);
    }
    this.#kept.set(key, { branch, until: now + (this.deps.ttlMs ?? DEFAULT_BRANCH_TTL_MS) });
  }
}

/** The reader the daemon wires: GitHub through the account seam, time from the kernel clock. */
export function defaultBranchReader(
  accounts: { api: DefaultBranchReaderDeps['api'] },
  clock: { nowMs(): number; after(delay: ReturnType<typeof milliseconds>, run: () => void): unknown },
): DefaultBranchDeps['defaultBranch'] {
  return new DefaultBranchReader({
    api: (account, call) => accounts.api(account, call),
    nowMs: () => clock.nowMs(),
    sleep: ms => new Promise<void>(done => void clock.after(milliseconds(ms), done)),
  }).read;
}
