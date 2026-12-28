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
export const MAX_PROJECT_REPOS = 500;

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

/** A folder relative to the project, `/`-separated, no `..`; `.` is the project folder itself. */
const RepoPathSchema = z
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
  );

/** The one sentence for a path that is not absolute: a relative one would resolve against the daemon's own folder. */
export const ExtraRepoMustBeAbsoluteMessage = 'a repository from elsewhere is named by its absolute folder';

const absoluteFolder = z
  .string()
  .min(1)
  .max(4096)
  .refine(path => path.startsWith('/'), { message: ExtraRepoMustBeAbsoluteMessage });

/** The most checkout folders one repository row remembers (the owner has a project of about 95). */
export const MAX_CHECKOUT_PATHS = 200;

/** One git repository inside a project folder. */
export const ProjectRepoSchema = z.strictObject({
  /** Relative to the project folder, `/`-separated, no `..`; `.` is the project folder itself. */
  path: RepoPathSchema,
  /** Where `origin` points, as `https://<host>/<owner>/<name>`. Never the remote as written: it may carry a token. */
  remote: z.string().min(1).max(2048).optional(),
  provider: z.enum(GIT_PROVIDERS).optional(),
  /** Root commits identify a repository with no remote. Unknown history is left absent. */
  rootCommits: z
    .array(z.string().regex(/^[a-f0-9]{40,64}$/u))
    .min(1)
    .optional(),
  /** The SSH nickname (a host in `~/.ssh/config`, such as `github-acorn`) this repository's remote is written with (as written, letter case included), when it resolves to GitHub. */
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
  /**
   * Where every one of those checkouts is (relative to the project folder, `path` included), so a ferret started in any
   * clone is known as this repository's. Written only with `checkouts`, sorted, and cut at {@link MAX_CHECKOUT_PATHS}.
   */
  checkoutPaths: z.array(RepoPathSchema).min(2).max(MAX_CHECKOUT_PATHS).optional(),
  /**
   * Every Git common directory the row's checkouts really have (absolute, as the scan read them: a clone's own `.git`, or the
   * main checkout's `.git` a linked work tree points at, which may sit outside the project folder). Written with the row, sorted
   * and cut at {@link MAX_CHECKOUT_PATHS}. A row written before this existed has none: its directories are then assumed to be each
   * checkout's own `.git`.
   */
  commonDirectories: z.array(absoluteFolder).min(1).max(MAX_CHECKOUT_PATHS).optional(),
  /** The account this repository uses instead of the project's first one. Kept across scans, by path. */
  account: ProjectAccountIdSchema.optional(),
});
export type ProjectRepo = z.infer<typeof ProjectRepoSchema>;

/** The most repositories from elsewhere one project keeps. */
export const MAX_EXTRA_REPOS = 500;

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
  /**
   * Where `origin` pointed when it was added, as `https://<host>/<owner>/<name>` (never the remote as written: it may carry a
   * token). Absent when the repository had no remote Ferretry can read: such a repository matches no remote.
   */
  remote: z.string().min(1).max(2048).optional(),
  provider: z.enum(GIT_PROVIDERS).optional(),
  /** The SSH nickname the remote was written with, when it resolves to GitHub (as on a scanned repository). */
  via: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/u, 'an SSH host is letters, digits, dots, hyphens and underscores')
    .optional(),
  viaPort: z.number().int().min(1).max(65_535).optional(),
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

// ─── the order a card's pull requests merge in (owner design: "one card, three repos") ─────────────────────────────

/** A repository as a pull request names it: `owner/name`, any letter case. */
const REPO_ADDRESS = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;

/** One repository address (`owner/name`) in a project's merge order. */
export const RepoAddressSchema = z.string().max(200).regex(REPO_ADDRESS, 'a repository as owner/name');

/**
 * The most addresses one project's merge order lists. NOT every repository the project can hold: an older build refuses a
 * `config/projects/<id>.yaml` with more than 100 lines of order (and with it that project's other settings), and the update's look
 * does not see config files. A repository the order does not name merges in the order it was found.
 */
export const MAX_REPO_ORDER = 100;
export const REPO_ORDER_TOO_LONG = `A merge order lists at most ${String(MAX_REPO_ORDER)} repositories; the others merge in the order they were found.`;

/** `PUT /v1/projects/:id/repo-order`: the whole list, first merges first. An empty list goes back to the order the repositories were found in. */
export const SetRepoOrderRequestSchema = z.strictObject({
  order: z.array(RepoAddressSchema).max(MAX_REPO_ORDER, REPO_ORDER_TOO_LONG),
});
export type SetRepoOrderRequest = z.infer<typeof SetRepoOrderRequestSchema>;

/** The `owner/name` a repository's `https://<host>/<owner>/<name>` remote names, in lower case; `undefined` for none. Total. */
export const repoAddressOf = (remote: string | undefined): string | undefined => {
  if (remote === undefined || !URL.canParse(remote)) return undefined;
  const [owner, name, ...rest] = new URL(remote).pathname.split('/').filter(part => part !== '');
  if (owner === undefined || name === undefined || rest.length > 0) return undefined;
  const address = `${owner}/${name.replace(/\.git$/iu, '')}`.toLowerCase();
  return REPO_ADDRESS.test(address) ? address : undefined;
};

/**
 * The order a project's repositories merge in, as lower-case `owner/name` addresses, first merges first: the owner's
 * saved order (as far as it names anything), then every found repository the saved order does not name, in the order the
 * scan found them. Nothing saved reads as the found order. Total; an address appears once.
 */
export const repoMergeOrder = (
  found: readonly Pick<ProjectRepo, 'remote'>[] | undefined,
  saved: readonly string[] | undefined,
): readonly string[] => {
  const order: string[] = [];
  const add = (address: string | undefined): void => {
    if (address !== undefined && !order.includes(address)) order.push(address);
  };
  for (const address of saved ?? []) add(address.toLowerCase());
  for (const repo of found ?? []) add(repoAddressOf(repo.remote));
  return order;
};

/** Where a repository stands in a merge order: its place in the list; one the list does not name comes after all that it names. */
export const repoRank = (order: readonly string[], repo: string): number => {
  const place = order.indexOf(repo.toLowerCase());
  return place === -1 ? order.length : place;
};

/** Which of two repositories merges first under an order: negative when `left` does. Unnamed ones are told apart by name, so the answer is total. */
export const compareRepos = (order: readonly string[], left: string, right: string): number =>
  repoRank(order, left) - repoRank(order, right) ||
  (left.toLowerCase() < right.toLowerCase() ? -1 : left.toLowerCase() > right.toLowerCase() ? 1 : 0);
