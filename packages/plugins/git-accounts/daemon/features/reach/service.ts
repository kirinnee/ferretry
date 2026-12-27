/**
 * "Which of my connected accounts may use these repositories?" (see contract/reach.ts for the four words and the rules). Handed to Projects
 * alone, through the port, about owner/name pairs Projects scanned itself. It reads, in this order, per account and repository:
 *   1. what the repository list HOLDS for that account right now (`RepositoryService.peek`, nothing is asked of GitHub): GitHub's own
 *      `canPush` says push or read; absent, not in the list, or nothing held = ask GitHub;
 *   2. ONE `GET /repos/:owner/:name` for that account (through `accounts.api`, the same way out as the list), one after the other.
 * Never a token, an address or a remote in the answer. A word is `none` only for a 404 (GitHub does not tell hidden from missing, neither do
 * we); a 401, a limit, a 403, no answer is `unknown` with its cause beside the ACCOUNT, never `none`.
 */
import {
  type GitAccount,
  type GitAccountId,
  type GitApiAnswer,
  type GitApiCall,
  type GitRepositoryList,
  MAX_REACH_ACCOUNTS,
  MAX_REACH_REPOSITORIES,
  type Reach,
  type ReachAnswer,
  type ReachCause,
  type ReachRepository,
} from '../../../contract/index.ts';

const NAME = /^[A-Za-z0-9._-]{1,100}$/u;

export interface ReachDeps {
  readonly accounts: {
    list(): Promise<readonly GitAccount[]>;
    api(id: GitAccountId, call: GitApiCall): Promise<GitApiAnswer>;
  };
  /** What is held for an account right now; GitHub is never asked by it. */
  readonly peek: (id: GitAccountId) => GitRepositoryList | undefined;
}

const keyOf = (repository: ReachRepository): string => `${repository.owner}/${repository.name}`.toLowerCase();

/** A GitHub reset time (seconds since 1970, as text) as an instant, when it is one. */
const resetOf = (headers: GitApiAnswer['headers']): string | undefined => {
  const seconds = Number(headers.rateLimitReset);
  return Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000).toISOString() : undefined;
};

export class ReachService {
  constructor(private readonly deps: ReachDeps) {}

  async reach(repositories: readonly ReachRepository[]): Promise<ReachAnswer> {
    // At most MAX_REACH_REPOSITORIES are answered; the answer has exactly as many words as were asked, at the same places.
    const asked = repositories.slice(0, MAX_REACH_REPOSITORIES);
    const fits = (repository: ReachRepository): boolean => NAME.test(repository.owner) && NAME.test(repository.name);
    const distinct = [...new Map(asked.filter(fits).map(repository => [keyOf(repository), repository])).values()];
    const everyone = await this.deps.accounts.list();
    // The accounts whose login is an owner asked about come first, then the order of the list; only MAX_REACH_ACCOUNTS are asked.
    const owners = new Set(asked.map(repository => repository.owner.toLowerCase()));
    const ordered = [
      ...everyone.filter(account => owners.has(account.login.toLowerCase())),
      ...everyone.filter(account => !owners.has(account.login.toLowerCase())),
    ];
    const chosen = ordered.slice(0, MAX_REACH_ACCOUNTS);
    let limitUntil: string | undefined;
    const accounts: ReachAnswer['accounts'][number][] = [];
    for (const account of chosen) {
      const words = new Map<string, Reach>();
      let cause: ReachCause | undefined;
      let stopped: ReachCause | undefined;
      const held = this.deps.peek(account.id);
      for (const repository of distinct) {
        const key = keyOf(repository);
        const row = held?.repositories.find(each => keyOf(each) === key);
        if (row?.canPush !== undefined) {
          words.set(key, row.canPush ? 'push' : 'read');
          continue;
        }
        if (stopped !== undefined) {
          words.set(key, 'unknown');
          continue;
        }
        const got = await this.#ask(account.id, repository);
        words.set(key, got.word);
        if (got.cause !== undefined) {
          cause ??= got.cause;
          if (got.cause === 'signed-out' || got.cause === 'limit') stopped = got.cause;
        }
        if (got.until !== undefined) limitUntil ??= got.until;
      }
      accounts.push({
        id: account.id,
        login: account.login,
        ...(cause === undefined ? {} : { cause }),
        reach: asked.map(repository => (fits(repository) ? (words.get(keyOf(repository)) ?? 'unknown') : 'unknown')),
      });
    }
    return {
      accounts,
      ...(limitUntil === undefined ? {} : { limitUntil }),
      notAsked: ordered.length - chosen.length,
    };
  }

  async #ask(
    id: GitAccountId,
    repository: ReachRepository,
  ): Promise<{ word: Reach; cause?: ReachCause; until?: string }> {
    let answer: GitApiAnswer;
    try {
      answer = await this.deps.accounts.api(id, {
        method: 'GET',
        path: `/repos/${repository.owner}/${repository.name}`,
      });
    } catch {
      return { word: 'unknown', cause: 'unreachable' };
    }
    if (answer.status === 200) {
      const permissions = (answer.body as { permissions?: { push?: unknown } } | null | undefined)?.permissions;
      if (permissions?.push === true) return { word: 'push' };
      if (permissions?.push === false) return { word: 'read' };
      return { word: 'unknown', cause: 'forbidden' };
    }
    if (answer.status === 404) return { word: 'none' };
    if (answer.status === 401) return { word: 'unknown', cause: 'signed-out' };
    const until = resetOf(answer.headers);
    if (answer.status === 429 || (answer.status === 403 && answer.headers.rateLimitRemaining === '0'))
      return { word: 'unknown', cause: 'limit', ...(until === undefined ? {} : { until }) };
    if (answer.status === 403) return { word: 'unknown', cause: 'forbidden' };
    return { word: 'unknown', cause: 'unreachable' };
  }
}
