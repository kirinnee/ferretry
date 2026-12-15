import { GIT_PROVIDERS, type GitProvider, InstantSchema } from '@ferretry/std';
import { z } from 'zod';

/**
 * A project is a folder that can hold several git repositories and be linked to several git accounts (r9 B5).
 *
 * An account here is a plain id string: this plugin does not know what an account is (B1's `git-accounts` owns that), so
 * a link is only the id the caller gave. A link outlives the account it names; {@link accountLinks} says which ones
 * point at an account that is gone.
 */

/** The most accounts one project links, and the most REPOSITORIES one scan answers (checkouts of one repository count once). */
export const MAX_PROJECT_ACCOUNTS = 32;
export const MAX_PROJECT_REPOS = 50;

/** The code hosts a repository can be recognised on: the one list in `@ferretry/std`, shared with git-accounts (neither contract may import the other). */
export type { GitProvider };

/** Why a scan did not see everything: it hit its folder limit, its time ran out, it found more repositories than it keeps, or something was refused or unreadable. */
export const REPO_TRUNCATIONS = ['folders', 'time', 'repos', 'refused'] as const;
export type RepoTruncation = (typeof REPO_TRUNCATIONS)[number];

/** One account id: text, no control characters, no padding. It is an identity of someone else's plugin, never a secret. */
export const ProjectAccountIdSchema = z
  .string()
  .min(1)
  .max(128)
  .refine(id => id === id.trim() && !/\p{Cc}/u.test(id), {
    message: 'an account id has no padding space or control character',
  });

/** One git repository inside a project folder. */
export const ProjectRepoSchema = z.strictObject({
  /** Relative to the project folder, `/`-separated, no `..`; `.` is the project folder itself. */
  path: z
    .string()
    .min(1)
    .max(1024)
    .refine(
      path =>
        path === '.' ||
        (!path.startsWith('/') && !path.split('/').some(part => part === '' || part === '..' || part === '.')),
      {
        message: 'a repository path is relative to the project and has no . or .. in it',
      },
    ),
  /** Where `origin` points, as `https://<host>/<owner>/<name>`. Never the remote as written: it may carry a token. */
  remote: z.string().min(1).max(2048).optional(),
  provider: z.enum(GIT_PROVIDERS).optional(),
  /** The SSH nickname (a host in `~/.ssh/config`, such as `github-atomi`) this repository's remote is written with (as written, letter case included), when it resolves to GitHub. */
  via: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/u, 'an SSH host is letters, digits, dots, hyphens and underscores')
    .optional(),
  /** The port that remote names after the nickname (`ssh://github-work:22/o/r`), when it names one. */
  viaPort: z.number().int().min(1).max(65_535).optional(),
  /**
   * How many checkouts of this repository the project folder holds (clones of one GitHub address, or a repository and its
   * linked work trees). `path` is the first of them. Absent means one; it is only ever written as 2 or more.
   */
  checkouts: z.number().int().min(1).max(100_000).optional(),
  /** The account this repository uses instead of the project's first one. Kept across scans, by path. */
  account: ProjectAccountIdSchema.optional(),
});
export type ProjectRepo = z.infer<typeof ProjectRepoSchema>;

/** The most repositories from elsewhere one project keeps. */
export const MAX_EXTRA_REPOS = 50;

/** The one sentence for a path that is not absolute: a relative one would resolve against the daemon's own folder. */
export const ExtraRepoMustBeAbsoluteMessage = 'a repository from elsewhere is named by its absolute folder';

const absoluteFolder = z
  .string()
  .min(1)
  .max(4096)
  .refine(path => path.startsWith('/'), { message: ExtraRepoMustBeAbsoluteMessage });

/**
 * One repository from elsewhere (owner Q1: "one home folder, plus adding repos from elsewhere"): a git repository that
 * sits OUTSIDE the project's folder and belongs to the project all the same. It is kept apart from `repos`, which a scan
 * of the folder rewrites, so a rescan never drops it.
 */
export const ExtraRepoSchema = z.strictObject({
  /** Absolute, resolved folder of the repository's top. */
  path: absoluteFolder,
  /**
   * The repository's Git common directory, read when it was added. A repository has one owner however many checkouts it has
   * (a main checkout and its linked work trees share this directory), so it is what a clash is judged on, not the path alone.
   */
  commonDirectory: absoluteFolder,
  addedAt: InstantSchema,
});
export type ExtraRepo = z.infer<typeof ExtraRepoSchema>;

/** `POST|DELETE /v1/projects/:id/repos/extra`: the repository's folder. */
export const ExtraRepoRequestSchema = z.strictObject({ path: absoluteFolder });
export type ExtraRepoRequest = z.infer<typeof ExtraRepoRequestSchema>;

/** A repository from elsewhere as the repository list shows it: marked `extra`, its path absolute. */
export const ExtraRepoEntrySchema = z.strictObject({ path: absoluteFolder, extra: z.literal(true) });
export type ExtraRepoEntry = z.infer<typeof ExtraRepoEntrySchema>;

/** `PUT /v1/projects/:id/accounts`: the whole list, in order (the first is the project's default). */
export const SetProjectAccountsRequestSchema = z.strictObject({
  accounts: z.array(ProjectAccountIdSchema).max(MAX_PROJECT_ACCOUNTS),
});
export type SetProjectAccountsRequest = z.infer<typeof SetProjectAccountsRequestSchema>;

/** `GET /v1/projects/:id/repos`: what a scan of the project folder found now. */
export const ProjectReposAnswerSchema = z.strictObject({
  /** The repositories found inside the folder (relative paths), then the project's repositories from elsewhere (absolute, `extra: true`). */
  repos: z.array(z.union([ProjectRepoSchema, ExtraRepoEntrySchema])).max(MAX_PROJECT_REPOS + MAX_EXTRA_REPOS),
  /** The scan stopped at a bound (too many repositories or folders): there may be more. */
  truncated: z.boolean(),
  /** Why, when `truncated`: the most useful reason when several apply (`folders`, then `repos`, then `refused`). */
  truncatedBy: z.enum(REPO_TRUNCATIONS).optional(),
});
export type ProjectReposAnswer = z.infer<typeof ProjectReposAnswerSchema>;

/** One account link as a screen shows it: `removed` when the account no longer exists. */
export interface AccountLink {
  readonly id: string;
  readonly removed: boolean;
}

/**
 * The project's account links against the accounts that exist now. A link whose account is gone stays, and reads
 * "account removed", so the project never silently loses a choice the owner made.
 */
export const accountLinks = (
  linked: readonly string[] | undefined,
  existing: readonly string[],
): readonly AccountLink[] => {
  const known = new Set(existing);
  return (linked ?? []).map(id => ({ id, removed: !known.has(id) }));
};
