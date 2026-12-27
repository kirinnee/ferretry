import { endpoint, endpoints } from '@ferretry/kernel/contract';
import { GIT_PROVIDERS } from '@ferretry/std';
import { z } from 'zod';
import { MAX_PROJECT_REPOS } from './repos.ts';
import { ProjectPathSchema } from './wire.ts';

/**
 * "A folder that is there already" (setup page 7/8): what git repositories lie in ONE chosen folder that is not a project yet, so the page can
 * offer "Make it a project" with its GitHub repository found by itself. It READS the folder only (the same bounded walk the project scan makes,
 * no GitHub call, nothing stored, nothing registered). It is a POST only because the endpoint table has no query string: the body is one folder.
 */
export const FolderReposRequestSchema = z.strictObject({ path: ProjectPathSchema });
export type FolderReposRequest = z.infer<typeof FolderReposRequestSchema>;

/** One repository found in the folder. `remote` is `host/owner/name`: never the remote as written, which may carry a token. */
/** What one account may do with a repository, as Git accounts says it (four words, one fact there; copied here, the contracts never import each other). */
export const FOLDER_REACH_WORDS = ['push', 'read', 'none', 'unknown'] as const;

export const FolderRepoAccountSchema = z.strictObject({
  id: z.string().min(1),
  login: z.string().min(1),
  reach: z.enum(FOLDER_REACH_WORDS),
});

export const FolderRepoSchema = z.strictObject({
  /** Relative to the chosen folder, `/`-separated; `.` is the folder itself. */
  path: z.string().min(1).max(1024),
  /** The folder's last name, for a row. */
  name: z.string().min(1).max(255),
  remote: z.string().min(1).max(512).optional(),
  provider: z.enum(GIT_PROVIDERS).optional(),
  /** The SSH nickname the remote is written with, when it resolves to GitHub. */
  via: z.string().max(100).optional(),
  /**
   * Who may use it, in the order of the accounts (at most 5 asked, 20 repositories per folder): the daemon names the repository from ITS OWN scan
   * (a token in a remote never leaves it) and asks Git accounts through a port. Only for a github.com remote; empty when none is connected.
   */
  accounts: z.array(FolderRepoAccountSchema).max(5),
});
export type FolderRepo = z.infer<typeof FolderRepoSchema>;

/** The project the folder already is, or lies inside: the page says so and offers to open it, never a second one. */
export const FolderProjectSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  /** `same`: the folder is the project; `inside`: the folder lies inside it. */
  relation: z.enum(['same', 'inside']),
});

export const FolderReposAnswerSchema = z.strictObject({
  /** The folder, absolute and resolved. */
  folder: ProjectPathSchema,
  repos: z.array(FolderRepoSchema).max(MAX_PROJECT_REPOS),
  /** The walk stopped at a bound: there may be more. */
  truncated: z.boolean(),
  /** Set when a limit was used up: when GitHub says it is back. */
  limitUntil: z.string().optional(),
  /** Present when the folder already is, or lies inside, a project. */
  project: FolderProjectSchema.optional(),
});
export type FolderReposAnswer = z.infer<typeof FolderReposAnswerSchema>;

export const FolderReposEndpoints = endpoints({
  /** Caller PERSON (filesystem.use, like the suggestions): a ferret does not browse folders for the owner. */
  folderRepos: endpoint('POST /v1/projects/folder-repos', {
    request: FolderReposRequestSchema,
    response: FolderReposAnswerSchema,
  }),
});
