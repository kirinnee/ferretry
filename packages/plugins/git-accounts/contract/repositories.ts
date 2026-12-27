/**
 * The repositories a connected GitHub account may see, to CHOOSE from instead of pasting an address (Projects start from GitHub).
 *
 * WHAT IS READ. One account's list, held in the daemon's memory only (at most ten minutes, a fixed top on rows), read with the
 * account's own token which never leaves the daemon. The page is a PERSON's: no port method, hook, command, tool, log, audit
 * line, backup or file carries a repository name from here (a private repository's name is private).
 *
 * WHERE IT COMES FROM (GitHub's own pages, read 2026-12-27; where a page does not say, this file says "cannot say"):
 * - `GET /user/repos`, https://docs.github.com/en/rest/repos/repos#list-repositories-for-the-authenticated-user : `affiliation`
 *   owner, collaborator, organization_member (all three by default); `sort=pushed`; `direction=desc`; `per_page` at most 100;
 *   `page`. Which token scopes it needs: CANNOT SAY (the page gives scopes only for creating a repository).
 * - Pages, https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api : the `Link` header carries
 *   `rel="next"`; absent on the last page. The daemon takes the next page as a page NUMBER and never follows a header's address.
 * - `GET /search/repositories`, https://docs.github.com/en/rest/search/search#search-repositories : at most 1,000 results for a
 *   search, 30 requests a minute when signed in, `incomplete_results` when a search ran out of time; a `user:`/`org:` qualifier
 *   for something the account cannot see answers 422. The qualifiers `in:name` and `fork:` are NOT on that page: CANNOT SAY from it.
 * - Rate limits, https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api : 5,000 requests an hour;
 *   `x-ratelimit-remaining`, `x-ratelimit-reset` (epoch seconds); 403 or 429 when over, `retry-after` when given.
 * - `GET /user/orgs`, https://docs.github.com/en/rest/orgs/orgs#list-organizations-for-the-authenticated-user : the organisations
 *   the authorization can act on; pending against active membership: CANNOT SAY.
 * - An organisation that limits apps, https://docs.github.com/en/organizations/managing-oauth-access-to-your-organizations-data/about-oauth-app-access-restrictions :
 *   an unapproved OAuth app has no API access to the organisation's private resources. Whether `/user/repos` then leaves them out,
 *   and whether ANY header or body says so: CANNOT SAY. The SAML single sign-on page
 *   (https://docs.github.com/en/authentication/authenticating-with-saml-single-sign-on/about-authentication-with-saml-single-sign-on)
 *   does not name an `X-GitHub-SSO` header at all: CANNOT SAY. So an organisation is named only as "no repositories of it are
 *   shown", never as a proved block.
 */
import { endpoint, endpoints } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { GitAccountIdSchema } from './wire.ts';

/** At most this many rows are read for one account (ten pages of 100); the answer says when there were more. */
export const GIT_REPOSITORY_LIMIT = 1000;
/** How long a read is kept in memory, at most. */
export const GIT_REPOSITORY_KEEP_MS = 10 * 60 * 1000;
/** A search is words of letters, digits and `._-`, at most this long; anything else is refused before GitHub is asked. */
export const GIT_REPOSITORY_SEARCH_MAX = 64;
export const GIT_REPOSITORY_SEARCH_PATTERN = /^[A-Za-z0-9._-]{1,64}$/u;

/** GitHub's own allowed letters for an owner and a repository name: a name is never a path or an option. */
export const GitHubNameSchema = z
  .string()
  .regex(/^[A-Za-z0-9._-]{1,100}$/u)
  .refine(name => name !== '.' && name !== '..' && !name.startsWith('-'));

/**
 * How the account is tied to the repository. DERIVED, not read: GitHub's list has no such field per row, so it is `owner` when the
 * owner is the account's own login, `organization` when the owner is an organisation of the account, else `collaborator`.
 */
export const GitRepositoryAffiliationSchema = z.enum(['owner', 'collaborator', 'organization']);
export type GitRepositoryAffiliation = z.infer<typeof GitRepositoryAffiliationSchema>;

export const GitRepositorySchema = z.strictObject({
  /** GitHub's numeric id of the repository: a tick keeps it, so a rename between the list and the copy still finds the same repository. */
  id: z.number().int().positive(),
  owner: GitHubNameSchema,
  name: GitHubNameSchema,
  private: z.boolean(),
  fork: z.boolean(),
  archived: z.boolean(),
  /** The last push; GitHub may give none for an empty repository. Newest first, none last. */
  pushedAt: z.iso.datetime().nullable(),
  defaultBranch: z.string().min(1).max(255),
  /** The plain address `https://github.com/<owner>/<name>`, built here from owner and name; the clone derives its own. */
  address: z.string().regex(/^https:\/\/github\.com\/[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}$/u),
  affiliation: GitRepositoryAffiliationSchema,
  /** GitHub's own `permissions.push` for this sign-in: true = may push, false = read only, ABSENT when GitHub does not say. A fact for the page's small word only; the daemon decides nothing from it. */
  canPush: z.boolean().optional(),
  /** GitHub's own number for the size, in kilobytes (ABOUT: it is not the size of the copy); the page shows it from about 500 MB. */
  sizeKb: z.number().int().nonnegative().optional(),
});
export type GitRepository = z.infer<typeof GitRepositorySchema>;

/** What went wrong, said apart: a failure is never an empty list. */
export const GitRepositoryProblemKindSchema = z.enum([
  /** The account's sign-in is refused (401): connect it again. */
  'signed-out',
  /** GitHub's limit for this account is used up; `until` says when it opens. */
  'limit-used-up',
  /** GitHub did not answer, or answered in a shape this app does not read. */
  'unreachable',
  /** The rows read so far are kept but a page after them failed. */
  'partial',
]);
export type GitRepositoryProblemKind = z.infer<typeof GitRepositoryProblemKindSchema>;

export const GitRepositoryProblemSchema = z.strictObject({
  kind: GitRepositoryProblemKindSchema,
  /** A plain sentence naming the account, for the page to show as it stands. */
  words: z.string().min(1).max(400),
  /** When a used-up limit opens again. */
  until: z.iso.datetime().optional(),
});
export type GitRepositoryProblem = z.infer<typeof GitRepositoryProblemSchema>;

/** An organisation of the account, and how many of its repositories are in the list. `seen: 0` carries the sentence that says so. */
export const GitRepositoryOrganisationSchema = z.strictObject({
  login: GitHubNameSchema,
  seen: z.number().int().nonnegative(),
  /** Only when `seen` is 0: "No repositories of <org> are shown. It may limit apps or need its own sign-in; GitHub does not say which." */
  words: z.string().min(1).max(300).optional(),
});

export const GitRepositoryListSchema = z.strictObject({
  account: GitAccountIdSchema,
  /** The account's login, so the page can name it. */
  login: GitHubNameSchema,
  /** Newest push first; at most `GIT_REPOSITORY_LIMIT` rows, or the hits of a search. */
  repositories: z.array(GitRepositorySchema).max(GIT_REPOSITORY_LIMIT),
  /** True when every repository the account can see is in `repositories`; false = there are more, search for them. */
  complete: z.boolean(),
  /** Why it is not complete: the limit cut it, or a page failed (then `problem` says which). Absent when `complete` is true. */
  incompleteBecause: z.enum(['limit', 'failure']).optional(),
  limit: z.literal(GIT_REPOSITORY_LIMIT),
  /** True when `repositories` are search hits ("what this account can see"), not the held list. */
  search: z.boolean(),
  /** When this whole answer was read from GitHub (an answer from memory keeps its own time), for "read 3 minutes ago" beside Refresh; `refresh` reads again. */
  readAt: z.iso.datetime(),
  /** After the repositories, never mixed with them: the organisations of the account and how many of their repositories are in the list. */
  organisations: z.array(GitRepositoryOrganisationSchema).max(100),
  problem: GitRepositoryProblemSchema.optional(),
});
export type GitRepositoryList = z.infer<typeof GitRepositoryListSchema>;

export const GitRepositorySearchRequestSchema = z.strictObject({
  words: z.string().regex(GIT_REPOSITORY_SEARCH_PATTERN),
});
export type GitRepositorySearchRequest = z.infer<typeof GitRepositorySearchRequestSchema>;

/**
 * A PERSON's routes (minimum operator, the capability of the account list, never stored). `read` answers what is held (reading from
 * GitHub the first time); `refresh` throws it away and reads again; `search` asks GitHub for words beyond the limit. Both POSTs only read.
 */
export const GitRepositoryEndpoints = endpoints({
  read: endpoint('GET /v1/git-accounts/:id/repositories', {
    response: GitRepositoryListSchema,
    names: { id: 'account id' },
  }),
  refresh: endpoint('POST /v1/git-accounts/:id/repositories/refresh', {
    response: GitRepositoryListSchema,
    names: { id: 'account id' },
  }),
  search: endpoint('POST /v1/git-accounts/:id/repositories/search', {
    request: GitRepositorySearchRequestSchema,
    maxBytes: 1024,
    response: GitRepositoryListSchema,
    names: { id: 'account id' },
  }),
});
