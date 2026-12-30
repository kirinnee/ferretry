import type { Brand } from '@ferretry/std';
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { MAX_PROJECT_ALIASES, PROJECT_HANDLE_PATTERN } from './handle.ts';
import {
  ExtraRepoSchema,
  MAX_EXTRA_REPOS,
  MAX_PROJECT_ACCOUNTS,
  MAX_PROJECT_REPOS,
  ProjectAccountIdSchema,
  ProjectRepoSchema,
} from './repos.ts';

/** A project's stable, daemon-local id. A path is not an identity. */
export type ProjectId = Brand<string, 'ProjectId'>;
export const ProjectIdSchema = z.uuid().transform(value => value as ProjectId);

/** A directory the daemon has deliberately registered as a launchable project (today's `ProjectInfoSchema`). */
export const ProjectInfoSchema = z.strictObject({
  id: ProjectIdSchema,
  name: z.string().trim().min(1),
  /**
   * The handle the project is pointed at by (`+ferretry`), made by `projectHandleOf` and unique on the machine. The daemon owns
   * it; a record written before handles reads as none and is given one at the next read or write, so a served list always has it.
   */
  handle: z.string().regex(PROJECT_HANDLE_PATTERN).optional(),
  /** The handles a rename left behind (newest first, at most ten): an old message still links. Absent reads as none. */
  aliases: z.array(z.string().regex(PROJECT_HANDLE_PATTERN)).max(MAX_PROJECT_ALIASES).optional(),
  /** Canonical, resolved workspace root. It can be a non-Git folder. */
  path: z.string().min(1),
  /** The deliberate action that created this record. Discoveries require confirmation. */
  source: z.enum(['existing-folder', 'clone', 'new-folder', 'confirmed-discovery']),
  createdAt: InstantSchema,
  /**
   * Present only when Git was attached while registering the folder: the repository the folder itself belongs to
   * (registration dedupes on it). The repositories INSIDE the folder are `repos`.
   */
  git: z.strictObject({ commonDirectory: z.string().min(1) }).optional(),
  lastActivity: InstantSchema.optional(),
  /**
   * The git accounts this project uses, by id; the first is the default. Absent (a record written before r9) reads as none.
   * Optional on purpose: the file stays `format: 1` and every older record stays valid as it is.
   */
  accounts: z.array(ProjectAccountIdSchema).max(MAX_PROJECT_ACCOUNTS).optional(),
  /** The repositories last found inside the folder (`GET /v1/projects/:id/repos` refreshes it). Absent reads as none yet. */
  repos: z.array(ProjectRepoSchema).max(MAX_PROJECT_REPOS).optional(),
  /**
   * Repositories from elsewhere: git repositories outside the folder that belong to the project. Kept apart from `repos`
   * so a rescan never drops one. Absent reads as none.
   */
  extraRepos: z.array(ExtraRepoSchema).max(MAX_EXTRA_REPOS).optional(),
  /**
   * When the project was archived (Projects design, "Archived"): hidden from the main list, its board read-only, no new ferret
   * starts in it. Absent is a project in use. Nothing of the project is deleted: unarchiving takes this away.
   */
  archivedAt: InstantSchema.optional(),
});
export type ProjectInfo = z.infer<typeof ProjectInfoSchema>;

/** A project named by id and name: what a refusal or an answer points at, never the whole record. */
export const ProjectRefSchema = z.strictObject({ id: ProjectIdSchema, name: z.string().min(1) });
export type ProjectRef = z.infer<typeof ProjectRefSchema>;

/** The most projects a registration answers as `contains`: a folder is not asked to list a whole disk. */
export const MAX_CONTAINED_PROJECTS = 500;

/**
 * What `POST /v1/projects` answers: the record, and — when the folder holds projects that were registered on their own
 * (the old nested records) — those in `contains`, so a screen can say they exist. `contains` is never stored.
 */
export const ProjectRegistrationSchema = ProjectInfoSchema.extend({
  contains: z.array(ProjectRefSchema).max(MAX_CONTAINED_PROJECTS).optional(),
});
export type ProjectRegistration = z.infer<typeof ProjectRegistrationSchema>;

/** The most deleted projects the registry remembers; the oldest is forgotten first. */
export const MAX_TOMBSTONES = 500;

/**
 * What stays of a deleted project (Projects design, "Deleted"): enough to say "gone" for its id and to recognise the same
 * folder or repositories being added again. Never the files, the settings or the board: those are not touched by a delete.
 */
export const ProjectTombstoneSchema = z.strictObject({
  id: ProjectIdSchema,
  name: z.string().min(1),
  /** The handle and aliases it had: kept so no later project is ever given one of them. Absent for a project deleted before handles. */
  handle: z.string().regex(PROJECT_HANDLE_PATTERN).optional(),
  aliases: z.array(z.string().regex(PROJECT_HANDLE_PATTERN)).max(MAX_PROJECT_ALIASES).optional(),
  /** The folder the project was registered at. */
  folder: z.string().min(1),
  /** The repository addresses it knew (`https://<host>/<owner>/<name>`, never with a credential). */
  repos: z.array(z.string().min(1).max(2048)).max(MAX_PROJECT_REPOS),
  deletedAt: InstantSchema,
});
export type ProjectTombstone = z.infer<typeof ProjectTombstoneSchema>;

export const ProjectListSchema = z.array(ProjectInfoSchema);
export type ProjectList = z.infer<typeof ProjectListSchema>;

/**
 * Whether a registered project path is an absolute root (POSIX: a leading `/`). A relative path would resolve against
 * the daemon's own working directory, letting a caller name a directory it cannot see.
 */
export const ProjectPathMustBeAbsoluteMessage =
  "a project path must be absolute; a relative path would resolve against the daemon's own directory";
export const ProjectPathSchema = z
  .string()
  // Never trimmed: a picked folder may end in a space, and trimming would name a different sibling path.
  .min(1)
  .refine(path => path.startsWith('/'), { message: ProjectPathMustBeAbsoluteMessage });

export const ProjectCloneUrlUnsupportedMessage = 'a clone address must be an https://, ssh:// or file:/// URL';

/** The transports a clone may use. */
const CLONE_TRANSPORTS: ReadonlySet<string> = new Set(['https:', 'ssh:', 'file:']);

/**
 * Whether git may be handed this exact text as a clone source. Judged on the RAW text as well as the parsed URL,
 * because git receives the raw text (the WHATWG parser repairs `https:/host`, strips a tab and accepts `ssh::x`, which
 * git reads as `<transport>::<address>`, the remote-helper syntax `ext::` uses to run a command). A host starting with
 * `-` is refused so it can never reach ssh as an option.
 */
function isProjectCloneUrl(value: string): boolean {
  if (/[\p{Cc}\s]/u.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  if (!CLONE_TRANSPORTS.has(url.protocol)) return false;
  if (!value.toLowerCase().startsWith(`${url.protocol}//`)) return false;
  if (url.protocol === 'file:') return url.host === '';
  return url.hostname !== '' && !url.hostname.startsWith('-');
}

export const ProjectCloneUrlSchema = z
  .string()
  .refine(isProjectCloneUrl, { message: ProjectCloneUrlUnsupportedMessage });

/** The folder `git clone` makes for an address: its last segment without `.git` (`…/you/project.git` → `project`). */
export const cloneFolderName = (url: string): string | null => {
  const text = url.trim();
  // The address's PATH names the repository: `https://github.com/` has none, and its host is not a folder name.
  const path = URL.canParse(text) ? new URL(text).pathname : '';
  const name = (path.split('/').filter(Boolean).pop() ?? '').replace(/\.git$/u, '');
  // One folder name, never a way out of the project: `..` and `.` name no repository.
  return name === '' || name === '.' || name === '..' ? null : name;
};

export const CloneRepoCredentialsMessage =
  'Use Accounts and secrets for sign-in, then paste a repository address without credentials.';

/**
 * SSH usernames (for example `git`) select an account; ANY userinfo on an http(s) address (a token is often sent as the
 * username) and any password embeds a credential. Judged on the parsed URL AND on the raw authority, because the parser
 * skips extra slashes (`https:///tok@host`) and git receives the raw text.
 */
export const cloneAddressHasCredentials = (value: string): boolean => {
  const text = value.trim();
  if (/^https?:[/\\]*[^/\\?#]*@/iu.test(text)) return true;
  if (!URL.canParse(text)) return false;
  const url = new URL(text);
  return url.password !== '' || (/^https?:$/u.test(url.protocol) && url.username !== '');
};

/** Existing-project clones accept remote sources only: local sources would bypass the folder reader's policy. */
export const CloneRepoRequestSchema = z.strictObject({
  url: ProjectCloneUrlSchema.refine(value => !URL.canParse(value) || new URL(value).protocol !== 'file:', {
    message: 'Use an https:// or ssh:// remote repository address; local sources are not allowed here.',
  }).refine(value => !cloneAddressHasCredentials(value), { message: CloneRepoCredentialsMessage }),
});
export type CloneRepoRequest = z.infer<typeof CloneRepoRequestSchema>;

/**
 * What a person says when the folder (or a repository) they add is one a deleted project had (Projects design, "Re-added"):
 * a deleted project's id to bring its board back under, or `fresh` to start a new one. Left out, a person's request that
 * matches a deleted project is refused with `tombstone_match` so they are asked.
 */
export const RestoreChoiceSchema = z.union([z.literal('fresh'), ProjectIdSchema]);
export type RestoreChoice = z.infer<typeof RestoreChoiceSchema>;

/** Every route is explicit: scanning a path is never a registration operation (today's `RegisterProjectRequestSchema`). */
export const RegisterProjectRequestSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('existing-folder'),
    restore: RestoreChoiceSchema.optional(),
    path: ProjectPathSchema,
    name: z.string().trim().min(1).optional(),
    /**
     * A PERSON's explicit "use my home folder anyway". Without it a folder that is the home folder, or above it, is refused
     * with `home_folder` (a sentence the app shows with two choices). A ferret that sends it is refused outright.
     */
    confirmHome: z.boolean().optional(),
  }),
  z.strictObject({
    kind: z.literal('confirmed-discovery'),
    restore: RestoreChoiceSchema.optional(),
    path: ProjectPathSchema,
    name: z.string().trim().min(1).optional(),
  }),
  z.strictObject({
    kind: z.literal('new-folder'),
    restore: RestoreChoiceSchema.optional(),
    path: ProjectPathSchema,
    name: z.string().trim().min(1).optional(),
    initializeGit: z.boolean().default(false),
  }),
  z.strictObject({
    kind: z.literal('clone'),
    restore: RestoreChoiceSchema.optional(),
    url: ProjectCloneUrlSchema,
    path: ProjectPathSchema,
    name: z.string().trim().min(1).optional(),
  }),
]);
export type RegisterProjectRequest = z.infer<typeof RegisterProjectRequestSchema>;

/** `state/projects/projects.json`: the whole registry, `format` first (§9.2). */
export const PROJECTS_FORMAT = 2;
export const ProjectsFileSchema = z.strictObject({
  format: z.literal(PROJECTS_FORMAT),
  projects: ProjectListSchema,
  /** Deleted projects, newest last. Absent reads as none. */
  tombstones: z.array(ProjectTombstoneSchema).max(MAX_TOMBSTONES).optional(),
});
export type ProjectsFile = z.infer<typeof ProjectsFileSchema>;

/** Why a registration or removal was refused. `registration_failed` is today's `project_registration_failed` (422). */
export const PROJECT_REFUSAL_CODES = [
  'registration_failed',
  'not_found',
  'inside_project',
  'repo_clash',
  'home_folder',
  'different_repo',
  'gone',
  'tombstone_match',
  /** A write that names what the record must still hold (`setAccounts`' `was`), and it holds something else now. */
  'changed',
] as const;

/**
 * The code (and 410 body) of a request for a project that was deleted: its id is never reused, so the answer is "gone", not
 * "not found". The sentence names the project.
 */
export const GONE_CODE = 'gone';

/**
 * The code (and 409 body) of a person's registration that matches a deleted project's folder or repositories: nothing is
 * made; the body names it as `tombstone: { id, name, deletedAt }` so the person is offered its board back or a fresh start.
 */
export const TOMBSTONE_MATCH_CODE = 'tombstone_match';

/** A deleted project named by id, name and when it went: what an offer to bring its board back points at. */
export const TombstoneRefSchema = z.strictObject({
  id: ProjectIdSchema,
  name: z.string().min(1),
  deletedAt: InstantSchema,
});
export type TombstoneRef = z.infer<typeof TombstoneRefSchema>;

/**
 * The code (and 422 body) of a repository from elsewhere that another project already holds, as its folder, something in it
 * or one of ITS repositories from elsewhere: the body names that project as `project: { id, name }`.
 */
export const REPO_CLASH_CODE = 'repo_clash';

/**
 * The code (and 422 body) of a registration of a folder that sits INSIDE a registered project: no second project is made;
 * the body names that project as `project: { id, name }` so a screen can offer to open it instead.
 */
export const INSIDE_PROJECT_CODE = 'inside_project';
/**
 * The code (and 422 body) of a registration of the home folder, or a folder above it, without `confirmHome`. Its sentence is
 * {@link HOME_FOLDER_WARNING}, which the app shows beside two choices: pick a folder inside, or use the home folder anyway.
 */
export const HOME_FOLDER_CODE = 'home_folder';

/**
 * The code (and 422 body) of a move onto a folder whose repository is not the one the project was set up with, without
 * `confirmDifferent`. Its sentence names both: "This folder's repo is X; the project's was Y. Move anyway?". A person's yes
 * (`confirmDifferent: true`) moves it: the project's account pins, SSH key and merge grants follow the id.
 */
export const DIFFERENT_REPO_CODE = 'different_repo';

/** What the daemon and the app both say when a project would be the whole home folder (owner words, one sentence per idea). */
export const HOME_FOLDER_WARNING =
  'This is your whole home folder. Ferrets and paired devices could see every file in it. Pick a project folder inside it instead.';
export type ProjectRefusalCode = (typeof PROJECT_REFUSAL_CODES)[number];
export const ProjectRefusalSchema = z.strictObject({
  code: z.enum(PROJECT_REFUSAL_CODES),
  message: z.string().min(1),
  /** With `inside_project` or `repo_clash`: the project the folder is inside, or the one that already holds the repository. */
  project: ProjectRefSchema.optional(),
  /** With `tombstone_match`: the deleted project the folder or repository matches. */
  tombstone: TombstoneRefSchema.optional(),
});
export type ProjectRefusal = z.infer<typeof ProjectRefusalSchema>;

/**
 * `PATCH /v1/projects/:id` (B5-19 S11): a project's name, and only that. The id, the board and the history stay; the folder
 * is never moved by a rename. Trimmed and never blank, as a name is at registration.
 */
export const RenameProjectRequestSchema = z.strictObject({ name: z.string().trim().min(1) });
export type RenameProjectRequest = z.infer<typeof RenameProjectRequestSchema>;

/**
 * `POST /v1/projects/:id/move` (Projects design, "Folder moved"): the person moved the project's folder on disk and says where it
 * is now. The project keeps its id, name, board, settings and accounts; only the folder changes. `confirmHome` is a PERSON's
 * explicit "use my home folder anyway", as at registration.
 */
export const MoveProjectRequestSchema = z.strictObject({
  folder: ProjectPathSchema,
  confirmHome: z.boolean().optional(),
  /** A PERSON's explicit "move anyway" to a folder whose repository is not the project's (`different_repo`). */
  confirmDifferent: z.boolean().optional(),
});
export type MoveProjectRequest = z.infer<typeof MoveProjectRequestSchema>;

/** A manual command only when the entire inventory is verified; otherwise the path and the reason repair is withheld. */
export const WorktreeMoveReportSchema = z.union([
  z.strictObject({ path: z.string(), command: z.string() }),
  z.strictObject({ path: z.string(), reason: z.string() }),
]);
export type WorktreeMoveReport = z.infer<typeof WorktreeMoveReportSchema>;

/**
 * What `POST /v1/projects/:id/move` answers: the project as it is now and — after a real move — its worktree report.
 * Reports offer manual commands only for a fully verified inventory; uncertain ownership carries a reason instead.
 * No repair runs automatically. Absent when the project was already there.
 */
export const MoveProjectAnswerSchema = ProjectInfoSchema.extend({
  worktrees: z
    .strictObject({
      repaired: z.number().int().min(0),
      left: z.number().int().min(0),
      reports: z.array(WorktreeMoveReportSchema).optional(),
    })
    .optional(),
});
export type MoveProjectAnswer = z.infer<typeof MoveProjectAnswerSchema>;

/** `GET /v1/projects/:id/folder`: whether the folder the project was registered at is still a folder on this machine. */
export const ProjectFolderStatusSchema = z.strictObject({ present: z.boolean() });
export type ProjectFolderStatus = z.infer<typeof ProjectFolderStatusSchema>;
