/**
 * "Where will it lie": the ONE question before the press of "copy these repositories" (A2). Shapes only; the route is added with
 * the copy (`POST /v1/git-accounts/:id/repositories/placement`, a PERSON's read: no token, nothing written, nothing audited).
 *
 * ROUTE RULES (A2, both MUST, dominik): "taken" tells the NAMES inside a folder, so the route carries the FOLDER EXPLORER'S gate and not only the
 * account list's right: filesystem use, outside the home the filesystem configure right, private folders refused, links resolved. For `project` it
 * is the same gate as that project's files (admit). A `folder` the page sends is checked against the folder the daemon itself holds for new
 * projects, and any other path goes through the same gate: it is never read just because the page sent it.
 *
 * The page works out NO name or path itself. It sends the same ids the press will send; the press works it out AGAIN and, when it
 * has changed, refuses with 409 and the new answer in `extra.placement`.
 */
import { z } from 'zod';
import { GitHubNameSchema } from './repositories.ts';

/** Ticks are a set of GitHub ids; at most this many are asked or copied at once per project (a fixed top, said out loud). */
export const GIT_COPY_MAX_QUEUED = 100;

export const GitPlacementRequestSchema = z
  .strictObject({
    /** The project the repositories go into. Absent in the setup: then `folder` is where new projects go. */
    project: z.string().min(1).max(200).optional(),
    /** The setup's folder for new projects (a path the daemon already knows, shown back to the person), only without `project`. */
    folder: z.string().min(1).max(4096).optional(),
    /** The GitHub ids the person ticked (the list's `id`); empty = only the facts for the whole list. */
    ids: z.array(z.number().int().positive()).max(GIT_COPY_MAX_QUEUED),
    /**
     * TICKS AT TWO ACCOUNTS. The page asks, and presses, once PER ACCOUNT. `alsoTicked` is how many MORE repositories are ticked at OTHER
     * accounts for the same base. More than 0 means own-folder, never straight-in (straight in only when ticked here + `alsoTicked` is 1).
     * Two repositories of one name are settled over both: the daemon decides the folder names at press time from what is on the disk AND
     * the names the other account's queued or running copies will use, compared as the disk does. The SECOND press gets its new name
     * through the 409 (`extra.placement`), the page shows it, and nothing is copied under a name that was not shown.
     */
    alsoTicked: z.number().int().min(0).max(1000).optional(),
  })
  .refine(request => (request.project === undefined) !== (request.folder === undefined), {
    message: 'name the project OR the folder, never both and never none',
  });
export type GitPlacementRequest = z.infer<typeof GitPlacementRequestSchema>;

/** Why a ticked repository is not copied; `words` is the sentence. */
export const GitPlacementWhySchema = z.enum([
  'in-project', // it belongs to this project already (no tick)
  'on-computer', // the same repository lies on this computer (may be linked, not copied again)
  'no-room', // not enough free room (GitHub's size, said "about")
  'renamed', // GitHub says the repository now has another owner or name than the person saw
  'gone', // the account cannot see it any more
  'too-many', // more than GIT_COPY_MAX_QUEUED ticked
  'project-is-repository', // the project's folder is itself a repository (a `.git` in it): nothing is copied into it
]);

export const GitPlacementRowSchema = z.strictObject({
  id: z.number().int().positive(),
  /** Where it will lie, a path the daemon built (shown as is). Absent when `why` says it will not be copied. */
  path: z.string().max(4096).optional(),
  /** The folder name inside `base`; differs from the repository's name when that name is taken ("anna-timetable"). */
  folderName: z.string().max(200).optional(),
  /** True when the name was changed because a folder of that name is there and is something else. May still be ticked. */
  renamed: z.boolean().optional(),
  /** When GitHub now names it differently than the list did: the owner/name to show instead. */
  nowCalled: z.string().max(200).optional(),
  why: GitPlacementWhySchema.optional(),
  words: z.string().max(300).optional(),
});

export const GitPlacementSchema = z.strictObject({
  /** The folder the repositories go into: the project's folder, or the setup's folder. */
  base: z.string().max(4096),
  /**
   * `straight-in`: the project's folder is EMPTY (nothing in it but our own part folder; a lone .DS_Store counts as empty, a .git never) and exactly
   * one ticked repository whose name equals the name of the project's FOLDER (not its title), compared as the disk does (capitals too),
   * is ticked, so it lies straight in the folder; `own-folder`: each lies in its own folder inside `base`. Decided here, once more at the move.
   */
  mode: z.enum(['straight-in', 'own-folder']),
  /** For ALL rows of the list, not only the ticked: what the words "will be <name>", "on this computer", "in this project" need. */
  facts: z.strictObject({
    /** Folder names in `base` (compared as the disk does), at most 2,000. */
    taken: z.array(z.string().max(200)).max(2000),
    /** True when `taken` stopped at 2,000 names: the page then never says "will be <name>" of a name it could not check (the press checks again). */
    takenMore: z.boolean().optional(),
    /** Ids that belong to the project already. */
    inProject: z.array(z.number().int().positive()).max(2000),
    inProjectMore: z.boolean().optional(),
    /** owner/name pairs found on this computer (registered projects' repositories). */
    onComputer: z.array(z.strictObject({ owner: GitHubNameSchema, name: GitHubNameSchema })).max(2000),
    onComputerMore: z.boolean().optional(),
  }),
  /** One row per ticked id, in the order sent. */
  rows: z.array(GitPlacementRowSchema).max(GIT_COPY_MAX_QUEUED),
  /** The key the press would add: "This adds a key to @anna at GitHub, used by all ferrets of this project." */
  key: z.strictObject({
    /** True when the project is linked to this account and its key stands there already (no sentence before the press). */
    present: z.boolean(),
    /** True when the account is linked to the project already. */
    linked: z.boolean(),
  }),
  /**
   * Which account a repository added LATER from elsewhere would use: always the project's FIRST account. When that is not the picked
   * account, the page says which account it will use (`laterUses` = its login) instead of staying silent.
   */
  laterUses: GitHubNameSchema.optional(),
  /** Free room for the queue, said "about" (kilobytes), when known. */
  freeKb: z.number().int().nonnegative().optional(),
});
export type GitPlacement = z.infer<typeof GitPlacementSchema>;
