/**
 * WHAT THE REPOSITORY LIST READS OF GIT ACCOUNTS. Projects does not depend on `git-accounts`: like the account list, these are
 * another plugin's routes called by key, and the shapes below are the ones in `git-accounts/contract/repositories.ts` (the file that
 * owns them; read there for where each field comes from and for what GitHub does not say). The rows are checked ONE BY ONE: a row
 * that does not fit (GitHub lets a name begin with "-") is left out and counted, so one odd repository never kills the list.
 *
 * NOTHING SECRET CAN BE HERE: a repository name is private to the person, so it is held in this page's memory only and never
 * logged, stored or handed to anything else.
 */
import { z } from 'zod';
import type { ProjectsClient } from '../../lib/client.ts';

const READ_ROUTE = 'GET /v1/git-accounts/:id/repositories';
const REFRESH_ROUTE = 'POST /v1/git-accounts/:id/repositories/refresh';
const SEARCH_ROUTE = 'POST /v1/git-accounts/:id/repositories/search';

const NamePattern = /^[A-Za-z0-9._-]{1,100}$/u;
const nameOk = (name: string): boolean =>
  NamePattern.test(name) && name !== '.' && name !== '..' && !name.startsWith('-');

const RepositorySchema = z.looseObject({
  id: z.number().int().positive(),
  owner: z.string().refine(nameOk),
  name: z.string().refine(nameOk),
  private: z.boolean(),
  fork: z.boolean(),
  archived: z.boolean(),
  pushedAt: z.string().nullable(),
  defaultBranch: z.string(),
  address: z.string(),
  affiliation: z.enum(['owner', 'collaborator', 'organization']),
  sizeKb: z.number().int().nonnegative().optional(),
  /** true = GitHub says may push, false = read only, absent = GitHub does not say. */
  canPush: z.boolean().optional(),
});
export type PickableRepository = z.infer<typeof RepositorySchema>;

const ProblemKindSchema = z.enum(['signed-out', 'limit-used-up', 'unreachable', 'partial']);
const ProblemSchema = z.looseObject({ kind: ProblemKindSchema, words: z.string(), until: z.string().optional() });
export type RepositoryProblem = z.infer<typeof ProblemSchema>;

const OrganisationSchema = z.looseObject({
  login: z.string(),
  seen: z.number().int().nonnegative(),
  words: z.string().optional(),
});

/** The answer with its rows judged one by one; `skipped` is how many could not be shown. */
const ListShapeSchema = z.looseObject({
  account: z.string().min(1),
  login: z.string().min(1),
  repositories: z.array(z.unknown()),
  complete: z.boolean(),
  incompleteBecause: z.enum(['limit', 'failure']).optional(),
  limit: z.number().int().positive(),
  search: z.boolean(),
  readAt: z.string(),
  organisations: z.array(OrganisationSchema),
  problem: ProblemSchema.optional(),
});

export interface RepositoryList {
  readonly account: string;
  readonly login: string;
  readonly repositories: readonly PickableRepository[];
  /** Rows the page could not show (a field that does not fit); said beside the list, never silently. */
  readonly skipped: number;
  readonly complete: boolean;
  readonly incompleteBecause: 'limit' | 'failure' | undefined;
  readonly limit: number;
  /** True when these are search hits. */
  readonly search: boolean;
  readonly readAt: string;
  readonly organisations: readonly {
    readonly login: string;
    readonly seen: number;
    readonly words?: string | undefined;
  }[];
  readonly problem: RepositoryProblem | undefined;
}

/** Parses an answer: the frame must fit (else this throws), each row is judged alone. */
export const parseRepositoryList = (answer: unknown): RepositoryList => {
  const shape = ListShapeSchema.parse(answer);
  const rows: PickableRepository[] = [];
  let skipped = 0;
  for (const row of shape.repositories) {
    const parsed = RepositorySchema.safeParse(row);
    if (parsed.success) rows.push(parsed.data);
    else skipped += 1;
  }
  return {
    account: shape.account,
    login: shape.login,
    repositories: rows,
    skipped,
    complete: shape.complete,
    incompleteBecause: shape.incompleteBecause,
    limit: shape.limit,
    search: shape.search,
    readAt: shape.readAt,
    organisations: shape.organisations,
    problem: shape.problem,
  };
};

export const readRepositories = async (client: ProjectsClient, account: string): Promise<RepositoryList> =>
  parseRepositoryList(await client.call(READ_ROUTE, { params: { id: account } }));

export const refreshRepositories = async (client: ProjectsClient, account: string): Promise<RepositoryList> =>
  parseRepositoryList(await client.call(REFRESH_ROUTE, { params: { id: account } }));

/** `words` is one word of letters, digits, `.`, `-`, `_`: the caller has made it so already (see `searchPlan`). */
export const searchRepositories = async (
  client: ProjectsClient,
  account: string,
  words: string,
): Promise<RepositoryList> =>
  parseRepositoryList(await client.call(SEARCH_ROUTE, { params: { id: account }, body: { words } }));
