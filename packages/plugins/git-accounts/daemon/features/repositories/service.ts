/**
 * The repositories an account may see, read with its token INSIDE the daemon (`accounts.api`), held in memory for a few minutes.
 *
 * Nothing here is written anywhere: no file, no log line, no audit entry, no state document. Whoever reads a repository's name
 * does so through a person's route. A read that fails is a failure with a sentence that names which one, never an empty list.
 */
import { ApiError } from '@ferretry/kernel/contract';
import { z } from 'zod';
import {
  GIT_ACCOUNT_CODES,
  GIT_REPOSITORY_KEEP_MS,
  GIT_REPOSITORY_LIMIT,
  GIT_REPOSITORY_SEARCH_PATTERN,
  type GitAccount,
  type GitAccountId,
  type GitApiAnswer,
  type GitApiCall,
  type GitRepository,
  type GitRepositoryList,
  GitRepositorySchema,
  type GitRepositoryProblem,
} from '../../../contract/index.ts';

/** A page of GitHub's list is at most this many rows (GitHub's own cap), and at most this many pages are read. */
const PAGE = 100;
const PAGES = GIT_REPOSITORY_LIMIT / PAGE;
/** Refresh reads GitHub again at most this often for one account, so nobody uses up the hourly 5,000 by pressing. */
export const REPOSITORY_REFRESH_MIN_MS = 10_000;
/** A fixed top on how many accounts are held, whatever is connected. */
const HELD_ACCOUNTS = 20;
/** A search names at most this many organisations (the query stays short). */
const SEARCH_ORGANISATIONS = 10;
/** Said when GitHub's list of organisations could not be read, so "none" and "not read" never look alike. */
const NO_ORGANISATIONS = ' The organisations of this account could not be read.';
/** A user or organisation login on GitHub: at most 39 letters, digits and hyphens. */
const GITHUB_LOGIN = /^[A-Za-z0-9-]{1,39}$/u;
/** The api accepts a query of at most 1,024 characters; the search stays well inside it, leaving organisations out (never complete) rather than being refused. */
const SEARCH_PATH_MAX = 960;

export interface RepositoryDeps {
  readonly accounts: {
    find(id: GitAccountId): Promise<GitAccount | undefined>;
    api(id: GitAccountId, call: GitApiCall): Promise<GitApiAnswer>;
    /** Counts the sign-ins and removals of the account: a held list is only good for the count it was read under. */
    signInEpoch(id: GitAccountId): number;
  };
  readonly now: () => number;
}

/** What a row of GitHub's list is read as: only these fields, only these types. */
const ApiRepositorySchema = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  owner: z.object({ login: z.string(), type: z.string().optional() }),
  private: z.boolean(),
  fork: z.boolean(),
  archived: z.boolean().optional(),
  pushed_at: z.string().nullable().optional(),
  default_branch: z.string().optional(),
  size: z.number().optional(),
  permissions: z.object({ push: z.boolean().optional() }).optional(),
});
const OrganisationSchema = z.object({ login: z.string() });

interface Held {
  readonly epoch: number;
  readonly at: number;
  readonly list: GitRepositoryList;
}

/** A failure to read GitHub, said apart. */
interface Failure {
  readonly kind: GitRepositoryProblem['kind'];
  readonly status: number;
  readonly code: string;
  readonly words: string;
  readonly until?: string;
}

export class RepositoryService {
  readonly #held = new Map<GitAccountId, Held>();
  readonly #reading = new Map<GitAccountId, { readonly epoch: number; readonly job: Promise<GitRepositoryList> }>();
  /** A failed read is answered from memory until `until` (a used-up limit) or ten seconds, so pressing again cannot make GitHub hold longer. */
  readonly #failed = new Map<
    GitAccountId,
    { readonly epoch: number; readonly until: number; readonly error: ApiError }
  >();

  constructor(private readonly deps: RepositoryDeps) {}

  /**
   * What is held for the account RIGHT NOW (within its ten minutes, under its current sign-in), or nothing: GitHub is never asked and
   * nothing is read. For a caller that must not cost a read ("reach" of a folder's repositories uses it first).
   */
  peek(id: GitAccountId): GitRepositoryList | undefined {
    return this.#heldFor(id)?.list;
  }

  /** The held list, or one read from GitHub. */
  async read(id: GitAccountId): Promise<GitRepositoryList> {
    const account = await this.#account(id);
    const held = this.#heldFor(id);
    if (held !== undefined) return held.list;
    return await this.#load(account);
  }

  /** Throws the held list away and reads again, at most every ten seconds; a read already running is joined. */
  async refresh(id: GitAccountId): Promise<GitRepositoryList> {
    const account = await this.#account(id);
    const held = this.#heldFor(id);
    if (held !== undefined && this.deps.now() - held.at < REPOSITORY_REFRESH_MIN_MS) return held.list;
    try {
      return await this.#load(account);
    } catch (error) {
      // A refresh that fails WHOLLY never replaces a whole list that is still within its ten minutes: the list comes back with the sentence beside it.
      const older = this.#heldFor(id);
      if (older === undefined || !(error instanceof ApiError) || error.status === 404) throw error;
      const until = error.extra?.until;
      return {
        ...older.list,
        problem: {
          kind: error.status === 401 ? 'signed-out' : error.status === 429 ? 'limit-used-up' : 'unreachable',
          words: `${error.message} The list shown is from an earlier read.`,
          ...(typeof until === 'string' ? { until } : {}),
        },
      };
    }
  }

  /** Words against the held list; beyond the limit (an incomplete list) GitHub's search is asked too. */
  // read-scoped: none — answers repository names (and their owners) of one account's own list; the typed words are matched, never echoed, and no ferret text goes through it
  async search(id: GitAccountId, words: string): Promise<GitRepositoryList> {
    if (!GIT_REPOSITORY_SEARCH_PATTERN.test(words))
      throw new ApiError(400, 'a search is letters, digits and . _ - only', GIT_ACCOUNT_CODES.invalidRequest);
    const epoch = this.deps.accounts.signInEpoch(id);
    const list = await this.read(id);
    const needle = words.toLowerCase();
    const local = list.repositories.filter(row => `${row.owner}/${row.name}`.toLowerCase().includes(needle));
    if (list.complete) return { ...list, repositories: local, search: true };
    const account = await this.#account(id);
    const logins = list.organisations.map(org => org.login).filter(login => GITHUB_LOGIN.test(login));
    const ownLogin = GITHUB_LOGIN.test(account.login) ? [`user:${account.login}`] : [];
    const base = [`${words} in:name fork:true`, ...ownLogin];
    const fits = (parts: readonly string[]): boolean =>
      `/search/repositories?q=${encodeURIComponent(parts.join(' '))}&per_page=${PAGE}`.length <= SEARCH_PATH_MAX;
    const asked = [...base];
    for (const login of logins.slice(0, SEARCH_ORGANISATIONS))
      if (fits([...asked, `org:${login}`])) asked.push(`org:${login}`);
    const query = asked.join(' ');
    // read-scoped: none — builds the request for GitHub's repository search from the typed words (a fixed pattern of letters, digits and . _ -); it reads no text itself
    const searchFor = (q: string): GitApiCall => ({
      method: 'GET',
      path: `/search/repositories?q=${encodeURIComponent(q)}&per_page=${PAGE}`,
    });
    let answer = await this.#ask(id, searchFor(query));
    // GitHub answers 422 when a `user:` or `org:` in the question is something this sign-in may not search (its page is not explicit for several
    // organisations at once): ask once more about the person alone, so one closed organisation cannot make every search fail.
    if (answer.answer?.status === 422)
      answer = await this.#ask(id, searchFor([`${words} in:name fork:true`, ...ownLogin].join(' ')));
    const failure = answer.failure ?? this.#failureOf(answer.answer, account.login);
    if (failure !== undefined) {
      return {
        ...list,
        repositories: local,
        search: true,
        complete: false,
        incompleteBecause: 'failure',
        problem: {
          kind: 'partial',
          words: failure.words,
          ...(failure.until === undefined ? {} : { until: failure.until }),
        },
      };
    }
    this.#sameSignIn(id, epoch);
    const body = answer.answer?.body as
      | { items?: unknown; total_count?: unknown; incomplete_results?: unknown }
      | undefined;
    const found = this.#rows(
      Array.isArray(body?.items) ? body.items : [],
      account.login,
      new Set(logins.map(l => l.toLowerCase())),
    );
    const hits = found.rows;
    const seen = new Set<number>();
    const merged = [...local, ...hits]
      .filter(row => !seen.has(row.id) && seen.add(row.id))
      .slice(0, GIT_REPOSITORY_LIMIT);
    // Never complete: the question names the person and at most ten organisations, so a repository where the person is only a
    // collaborator, or an eleventh organisation, is not in it. "Nothing found" must not claim more than that.
    return {
      ...list,
      repositories: sorted(merged),
      search: true,
      complete: false,
      incompleteBecause: 'limit' as const,
    };
  }

  /** The account is gone or has a new sign-in: nothing held for it is good any more, and a read on its way is not kept. */
  drop(id: GitAccountId): void {
    this.#held.delete(id);
    this.#failed.delete(id);
    this.#reading.delete(id);
  }

  #heldFor(id: GitAccountId): Held | undefined {
    const held = this.#held.get(id);
    if (held === undefined) return undefined;
    if (this.deps.now() - held.at >= GIT_REPOSITORY_KEEP_MS || held.epoch !== this.deps.accounts.signInEpoch(id)) {
      this.#held.delete(id);
      return undefined;
    }
    return held;
  }

  async #account(id: GitAccountId): Promise<GitAccount> {
    const account = await this.deps.accounts.find(id);
    if (account === undefined) throw new ApiError(404, 'no such Git account', GIT_ACCOUNT_CODES.unknownAccount);
    return account;
  }

  #sameSignIn(id: GitAccountId, epoch: number): void {
    if (epoch !== this.deps.accounts.signInEpoch(id))
      throw new ApiError(
        409,
        'the account was signed in again while its repositories were read; ask again',
        GIT_ACCOUNT_CODES.invalidRequest,
      );
  }

  /** ONE read for each account at a time: a second ask joins it. */
  async #load(account: GitAccount): Promise<GitRepositoryList> {
    const epoch = this.deps.accounts.signInEpoch(account.id);
    // A read that began under another sign-in is never joined: it is its own new read, and the old one clears nothing of it.
    const running = this.#reading.get(account.id);
    if (running !== undefined && running.epoch === epoch) return await running.job;
    const failed = this.#failed.get(account.id);
    if (failed !== undefined) {
      if (failed.epoch === epoch && this.deps.now() < failed.until) throw failed.error;
      this.#failed.delete(account.id);
    }
    const job = this.#readAll(account, epoch).then(list => this.#keep(account.id, epoch, list));
    const mine = { epoch, job };
    this.#reading.set(account.id, mine);
    try {
      return await job;
    } finally {
      if (this.#reading.get(account.id) === mine) this.#reading.delete(account.id);
    }
  }

  /** Calls `accounts.api`, turning a thrown refusal into a failure. */
  async #ask(id: GitAccountId, call: GitApiCall): Promise<{ answer?: GitApiAnswer; failure?: Failure }> {
    try {
      return { answer: await this.deps.accounts.api(id, call) };
    } catch (error) {
      const status = error instanceof ApiError ? error.status : 0;
      if ((await this.deps.accounts.find(id)) === undefined)
        throw new ApiError(404, 'no such Git account', GIT_ACCOUNT_CODES.unknownAccount);
      if (status === 401) return { failure: this.#signedOut(await this.#loginOf(id)) };
      return { failure: this.#unreachable(await this.#loginOf(id)) };
    }
  }

  async #loginOf(id: GitAccountId): Promise<string> {
    return (await this.deps.accounts.find(id))?.login ?? 'this account';
  }

  async #readAll(account: GitAccount, epoch: number): Promise<GitRepositoryList> {
    const id = account.id;
    const rows: GitRepository[] = [];
    let complete = false;
    let problem: Failure | undefined;
    let skipped = 0;
    let orgLogins = new Set<string>();
    const organisationsRead = await this.#organisations(id);
    const organisations = organisationsRead.logins;
    orgLogins = new Set(organisations.map(login => login.toLowerCase()));
    for (let page = 1; page <= PAGES; page += 1) {
      const path = `/user/repos?affiliation=owner,collaborator,organization_member&sort=pushed&direction=desc&per_page=${PAGE}&page=${page}`;
      const got = await this.#ask(id, { method: 'GET', path });
      const failure = got.failure ?? this.#failureOf(got.answer, account.login);
      if (failure !== undefined) {
        problem = failure;
        break;
      }
      const body = got.answer?.body;
      if (!Array.isArray(body)) {
        problem = this.#unreachable(account.login);
        break;
      }
      const read = this.#rows(body, account.login, orgLogins);
      rows.push(...read.rows);
      skipped += read.skipped;
      const next = (got.answer?.headers.link ?? '').includes('rel="next"');
      if (!next) {
        complete = true;
        break;
      }
      if (got.answer?.headers.rateLimitRemaining === '0' && page < PAGES) {
        problem = this.#limit(account.login, got.answer.headers.rateLimitReset, got.answer.headers.retryAfter);
        break;
      }
    }
    if (problem !== undefined && rows.length === 0) {
      const error = new ApiError(
        problem.status,
        problem.words,
        problem.code,
        undefined,
        problem.until === undefined ? undefined : { until: problem.until },
      );
      const until =
        problem.until !== undefined ? Date.parse(problem.until) : this.deps.now() + REPOSITORY_REFRESH_MIN_MS;
      this.#failed.set(id, { epoch, until, error });
      throw error;
    }
    // The last look in one go: the account is still there, then the count, then nothing to wait for before it is held.
    if ((await this.deps.accounts.find(id)) === undefined)
      throw new ApiError(404, 'no such Git account', GIT_ACCOUNT_CODES.unknownAccount);
    this.#sameSignIn(id, epoch);
    // A push between two pages moves a row onto the next page: each repository stands once, by its id.
    const seenIds = new Set<number>();
    const once = rows.filter(row => !seenIds.has(row.id) && seenIds.add(row.id));
    const ordered = sorted(once).slice(0, GIT_REPOSITORY_LIMIT);
    const now = this.deps.now();
    const list: GitRepositoryList = {
      account: id,
      login: account.login,
      repositories: ordered,
      complete,
      ...(complete ? {} : { incompleteBecause: problem === undefined ? ('limit' as const) : ('failure' as const) }),
      limit: GIT_REPOSITORY_LIMIT,
      search: false,
      readAt: new Date(now).toISOString(),
      organisations: organisationRows(organisations, ordered, complete),
      ...(problem !== undefined
        ? {
            problem: {
              kind: 'partial' as const,
              words: problem.words + oddWords(skipped) + (organisationsRead.read ? '' : NO_ORGANISATIONS),
              ...(problem.until === undefined ? {} : { until: problem.until }),
            },
          }
        : skipped > 0 || !organisationsRead.read
          ? {
              problem: {
                kind: 'partial' as const,
                words: (oddWords(skipped) + (organisationsRead.read ? '' : NO_ORGANISATIONS)).trim(),
              },
            }
          : {}),
    };
    return list;
  }

  /** A read that broke half way never replaces an older, more whole list that is still within its ten minutes. */
  #keep(id: GitAccountId, epoch: number, list: GitRepositoryList): GitRepositoryList {
    const older = this.#heldFor(id);
    if (
      list.incompleteBecause === 'failure' &&
      older !== undefined &&
      (older.list.complete || older.list.repositories.length > list.repositories.length)
    ) {
      const problem = list.problem ?? { kind: 'partial' as const, words: 'GitHub did not answer in full.' };
      return {
        ...older.list,
        problem: { ...problem, words: `${problem.words} The list shown is from an earlier read.` },
      };
    }
    this.#hold(id, { epoch, at: this.deps.now(), list });
    return list;
  }

  #hold(id: GitAccountId, held: Held): void {
    this.#held.set(id, held);
    while (this.#held.size > HELD_ACCOUNTS) {
      const oldest = this.#held.keys().next().value;
      if (oldest === undefined) break;
      this.#held.delete(oldest);
    }
  }

  /** The account's organisations (one page of GitHub's list); a failure here says nothing about them rather than guessing. */
  async #organisations(id: GitAccountId): Promise<{ logins: string[]; read: boolean }> {
    const got = await this.#ask(id, { method: 'GET', path: `/user/orgs?per_page=${PAGE}` });
    const body = got.answer?.status === 200 ? got.answer.body : undefined;
    if (!Array.isArray(body)) return { logins: [], read: false };
    const logins: string[] = [];
    for (const item of body) {
      const org = OrganisationSchema.safeParse(item);
      if (org.success && GITHUB_LOGIN.test(org.data.login)) logins.push(org.data.login);
    }
    return { logins: logins.slice(0, 100), read: true };
  }

  /** Judged row by row: an odd row is left out and counted, it never fails the list. */
  #rows(
    items: readonly unknown[],
    login: string,
    organisations: ReadonlySet<string>,
  ): { rows: GitRepository[]; skipped: number } {
    const rows: GitRepository[] = [];
    let skipped = 0;
    for (const item of items) {
      const api = ApiRepositorySchema.safeParse(item);
      if (!api.success) {
        skipped += 1;
        continue;
      }
      const owner = api.data.owner.login;
      const affiliation =
        owner.toLowerCase() === login.toLowerCase()
          ? ('owner' as const)
          : api.data.owner.type === 'Organization' || organisations.has(owner.toLowerCase())
            ? ('organization' as const)
            : ('collaborator' as const);
      const pushed =
        api.data.pushed_at === null || api.data.pushed_at === undefined ? null : new Date(api.data.pushed_at);
      const row = GitRepositorySchema.safeParse({
        id: api.data.id,
        owner,
        name: api.data.name,
        private: api.data.private,
        fork: api.data.fork,
        archived: api.data.archived ?? false,
        pushedAt: pushed === null || Number.isNaN(pushed.getTime()) ? null : pushed.toISOString(),
        defaultBranch:
          api.data.default_branch !== undefined && api.data.default_branch !== '' ? api.data.default_branch : 'main',
        address: `https://github.com/${owner}/${api.data.name}`,
        affiliation,
        ...(api.data.permissions?.push === undefined ? {} : { canPush: api.data.permissions.push }),
        ...(api.data.size === undefined || !Number.isFinite(api.data.size) || api.data.size < 0
          ? {}
          : { sizeKb: Math.floor(api.data.size) }),
      });
      if (row.success) rows.push(row.data);
      else skipped += 1;
    }
    return { rows, skipped };
  }

  /** What a non-200 answer means for this read. */
  #failureOf(answer: GitApiAnswer | undefined, login: string): Failure | undefined {
    if (answer === undefined) return this.#unreachable(login);
    if (answer.status === 200) return undefined;
    if (answer.status === 401) return this.#signedOut(login);
    const headers = answer.headers;
    if (
      answer.status === 429 ||
      (answer.status === 403 && (headers.rateLimitRemaining === '0' || headers.retryAfter !== undefined))
    )
      return this.#limit(login, headers.rateLimitReset, headers.retryAfter);
    if (answer.status === 403 || answer.status === 422)
      return {
        kind: 'unreachable',
        status: 403,
        code: GIT_ACCOUNT_CODES.providerRefused,
        words: `GitHub refused to list the repositories of @${login}.`,
      };
    return this.#unreachable(login);
  }

  #signedOut(login: string): Failure {
    return {
      kind: 'signed-out',
      status: 401,
      code: GIT_ACCOUNT_CODES.tokenRejected,
      words: `GitHub no longer accepts the sign-in of @${login}. Connect it again.`,
    };
  }

  #unreachable(login: string): Failure {
    return {
      kind: 'unreachable',
      status: 502,
      code: GIT_ACCOUNT_CODES.providerUnreachable,
      words: `GitHub did not answer for @${login}. Try again in a minute.`,
    };
  }

  #limit(login: string, reset: string | undefined, retryAfter: string | undefined): Failure {
    const now = this.deps.now();
    const seconds = retryAfter !== undefined && /^[0-9]{1,6}$/u.test(retryAfter) ? Number(retryAfter) : undefined;
    const epoch = reset !== undefined && /^[0-9]{1,12}$/u.test(reset) ? Number(reset) * 1000 : undefined;
    const at = seconds !== undefined ? now + seconds * 1000 : epoch !== undefined && epoch > now ? epoch : now + 60_000;
    const until = new Date(at).toISOString();
    return {
      kind: 'limit-used-up',
      status: 429,
      code: GIT_ACCOUNT_CODES.providerRefused,
      words: `GitHub's limit for @${login} is used up for now. Try again later.`,
      until,
    };
  }
}

/** Newest push first, repositories GitHub gave no push time for last, ties by name. */
function sorted(rows: readonly GitRepository[]): GitRepository[] {
  return [...rows].sort((a, b) => {
    if (a.pushedAt !== b.pushedAt) {
      if (a.pushedAt === null) return 1;
      if (b.pushedAt === null) return -1;
      return a.pushedAt < b.pushedAt ? 1 : -1;
    }
    return `${a.owner}/${a.name}`.localeCompare(`${b.owner}/${b.name}`);
  });
}

/** Each organisation of the account and how many of its repositories are in the list; none = the sentence that says so, nothing more. */
function organisationRows(
  logins: readonly string[],
  rows: readonly GitRepository[],
  complete: boolean,
): GitRepositoryList['organisations'] {
  return logins.map(login => {
    const seen = rows.filter(row => row.owner.toLowerCase() === login.toLowerCase()).length;
    return seen > 0
      ? { login, seen }
      : {
          login,
          seen,
          words: complete
            ? `No repositories of ${login} are shown. It may limit apps or need its own sign-in; GitHub does not say which.`
            : `None of ${login}'s among the first ${GIT_REPOSITORY_LIMIT.toLocaleString('en-US')}; search for them.`,
        };
  });
}

/** How many rows of GitHub's answer could not be shown (a name or field that does not fit), said once and plainly. */
function oddWords(skipped: number): string {
  if (skipped === 0) return '';
  return skipped === 1
    ? ' 1 repository could not be shown (its name or details do not fit).'
    : ` ${skipped} repositories could not be shown (their names or details do not fit).`;
}
