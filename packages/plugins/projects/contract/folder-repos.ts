import { endpoint, endpoints } from '@ferretry/kernel/contract';
import { GIT_PROVIDERS } from '@ferretry/std';
import { z } from 'zod';
import { MAX_PROJECT_REPOS } from './repos.ts';
import { ProjectIdSchema, ProjectPathSchema } from './wire.ts';

/**
 * "A folder that is there already" (setup page 7/8): what git repositories lie in ONE chosen folder that is not a project yet, so the page can
 * offer "Make it a project" with its GitHub repository found by itself. It READS: the folder (the same bounded walk the project scan makes, through
 * the policy of private folders, never following a link out of the folder, git run with no hooks, filters or fsmonitor) and, for a github.com
 * remote, what each connected account may do there (GitHub reads, through Git accounts' port; see `accounts`). Nothing is stored or registered.
 * It is a POST only because the endpoint table has no query string: the body is one folder. A person's call (filesystem.use, the folder
 * explorer's outside-home gate); a ferret never reaches it.
 */
export const FolderReposRequestSchema = z.strictObject({ path: ProjectPathSchema });
export type FolderReposRequest = z.infer<typeof FolderReposRequestSchema>;

/** `host/owner/name` out of plain letters only: no `@`, no `:`, no `?`, so a token in a remote cannot leave by mistake. */
const REMOTE_PATTERN = /^[a-z0-9.-]{1,253}\/[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}$/u;
const NICKNAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/u;

/** What one account may do with a repository, as Git accounts says it (four words, one fact there; copied here, the contracts never import each other). */
export const FOLDER_REACH_WORDS = ['push', 'read', 'none', 'unknown'] as const;

/** Why a word is `unknown`: the person does something different for each (connect again, wait, try again, ask the owner). */
export const FOLDER_REACH_CAUSES = ['signed-out', 'limit', 'unreachable', 'forbidden'] as const;

export const FolderRepoAccountSchema = z.strictObject({
  id: z.string().min(1),
  login: z.string().min(1),
  reach: z.enum(FOLDER_REACH_WORDS),
  /** Only beside `unknown`, when the reason is known. */
  cause: z.enum(FOLDER_REACH_CAUSES).optional(),
});

/** One repository found in the folder (a worktree or submodule is not a second repository: what the scan already says). */
export const FolderRepoSchema = z.strictObject({
  /** Relative to the chosen folder, `/`-separated; `.` is the folder itself. */
  path: z.string().min(1).max(1024),
  /** The folder's last name, for a row. */
  name: z.string().min(1).max(255),
  /** `host/owner/name`, never the remote as written; a remote that does not fit the pattern is left out. */
  remote: z.string().regex(REMOTE_PATTERN).optional(),
  provider: z.enum(GIT_PROVIDERS).optional(),
  /** The SSH nickname the remote is written with, when it resolves to GitHub; one that does not fit is left out. */
  via: z.string().regex(NICKNAME_PATTERN).optional(),
  /**
   * Who may use it, in the order of the connected accounts. ABSENT = NOT ASKED (the repository is not on github.com, or it is the 21st or later);
   * an EMPTY list = no account is connected. Never read an absent list as "none". The accounts asked first are those whose login is the owner,
   * then the order of the accounts list; at most 5 accounts are asked (see `accountsNotAsked`).
   */
  accounts: z.array(FolderRepoAccountSchema).max(5).optional(),
  /**
   * Already listed or linked in a project of its own: the page says "already in <name>" and does not claim it twice. The HOME project (its
   * folder is the home or above) lists every repository below it and is NEVER named here: a folder with two repositories, home a project,
   * has no "already in" and both can be ticked.
   */
  project: z.strictObject({ id: ProjectIdSchema, name: z.string().min(1) }).optional(),
});
export type FolderRepo = z.infer<typeof FolderRepoSchema>;

/**
 * The project the folder already is, or lies inside: the page says so and offers to open it, never a second one. A folder that HOLDS a project
 * further down is allowed (that deeper project counts for its own). The person's HOME project (`isHome` in the resolver) holds every folder:
 * it is never said to be `inside` (or no project could be made at all); only when the chosen folder IS the home folder itself and it is a
 * project already is it named, as `same`, so a second one is not made of it.
 */
export const FolderProjectSchema = z.strictObject({
  id: ProjectIdSchema,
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
  /** Connected accounts beyond the 5 asked, so the page can say "cannot say" and open the menu for all; 0 when every account was asked. */
  accountsNotAsked: z.number().int().min(0),
  /** Set when a limit was used up: when GitHub says it is back. */
  limitUntil: z.string().optional(),
  /** Present when no account was asked because of the caller: `no-right` = this device may not see the connected accounts; `step-up` = it may, after it unlocks with its passkey (the page offers to unlock). Absent: accounts were asked, or `accounts` absent means not asked for another reason. Read `accounts` absent FIRST: `accountsNotAsked` 0 alone never means every account was asked. */
  accountsHidden: z.enum(['no-right', 'step-up']).optional(),
  /** Present when the folder already is, or lies inside, a project (the home project only as `same`). */
  project: FolderProjectSchema.optional(),
});
export type FolderReposAnswer = z.infer<typeof FolderReposAnswerSchema>;

export const FolderReposEndpoints = endpoints({
  folderRepos: endpoint('POST /v1/projects/folder-repos', {
    request: FolderReposRequestSchema,
    /** One absolute folder (at most 4,096 characters) in a small JSON body. */
    maxBytes: 8 * 1024,
    response: FolderReposAnswerSchema,
  }),
});
