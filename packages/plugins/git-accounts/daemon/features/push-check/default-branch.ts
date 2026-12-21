/**
 * WHICH REFS A FERRET MAY NOT PUSH TO (owner Q4: "helpers never merge; only a lead, with the owner's grant"). A push that
 * changes the default branch IS a merge with no pull request, so it needs the same grant a merge does.
 *
 * The SSH helper sees the repository a push goes to, never the branches in it; the pushed refs travel inside git's own
 * stream. So the daemon decides WHICH refs are off limits here and the helper (`cli/adapters/ssh.ts`) enforces it by
 * reading the command list git sends first, before ssh sends a byte.
 */
import { milliseconds } from '@ferretry/std';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import type { GitAccount, GitApiAnswer, GitApiCall } from '../../../contract/index.ts';

/** A branch name worth putting in a protected ref: no NUL, no whitespace, a bounded length (GitHub's own bound is 255). */
const USABLE = /^[^\0\s]{1,250}$/u;

/** How long a push waits for GitHub to name the default branch before it is refused (the API's own wait is a minute). */
export const DEFAULT_BRANCH_TIMEOUT_MS = 3_000;
/** How long one answer is kept per repository for a read that does not ask for `fresh` (a push always does). */
export const DEFAULT_BRANCH_TTL_MS = 3 * 60_000;
/** The answers that will not change by asking again: the token expired (401), cannot see the repository (403, 404). */
const PERMANENT_STATUS: ReadonlySet<number> = new Set([401, 403, 404]);
/** The most repositories remembered at once; the oldest answer goes first. */
const MAX_REMEMBERED = 256;

/**
 * GitHub said no to reading the repository (401, 403 or 404): the account's token expired or cannot see it. Asking again
 * in a moment will not change that, so the sentence tells the person to reconnect the account instead.
 */
export const UNREAD_FOR_GOOD = Object.freeze({ unread: 'for-good' as const });
type UnreadForGood = typeof UNREAD_FOR_GOOD;

/** What a read of the default branch gives: its name, nothing yet (a failure that may pass), or a refusal that will not. */
export type DefaultBranchRead = string | undefined | UnreadForGood;

export interface DefaultBranchDeps {
  readonly mayPushDefault: (ferret: string, project: ProjectInfo['id']) => Promise<boolean>;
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
 * What a push by this ferret may not touch: nothing (granted), these refs, or "cannot say yet" (the push may then only
 * CREATE branches: a new branch cannot be the one that is the default). `forGood` says asking again will not help.
 */
export type DefaultBranchRefs =
  | { readonly kind: 'free' }
  | { readonly kind: 'protect'; readonly refs: readonly string[] }
  | { readonly kind: 'unknown'; readonly forGood: boolean };

/**
 * The refs this push may not change. Never throws: a failure to read the grant is "no grant", and a failure to read the
 * default branch is `unknown`, which the check turns into "create branches only" (a push that changes an existing branch
 * fails closed while GitHub cannot be asked; guessing main/master/trunk/develop left a repository with another default open).
 */
export async function defaultBranchRefs(
  deps: DefaultBranchDeps,
  ferret: string,
  project: ProjectInfo['id'],
  account: GitAccount['id'],
  repository: string,
): Promise<DefaultBranchRefs> {
  const granted = await deps.mayPushDefault(ferret, project).catch(() => false);
  if (granted) return { kind: 'free' };
  // A push may update or delete an existing ref, and the daemon cannot tell which before the helper reads the pushed refs,
  // so the answer is read from GitHub at this moment: a kept one still protects the branch that WAS the default after a rename.
  const named = await deps.defaultBranch(account, repository, { fresh: true }).catch(() => undefined);
  if (named === UNREAD_FOR_GOOD) return { kind: 'unknown', forGood: true };
  if (typeof named !== 'string' || !USABLE.test(named)) return { kind: 'unknown', forGood: false };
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
        if (PERMANENT_STATUS.has(done.status)) return UNREAD_FOR_GOOD;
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
