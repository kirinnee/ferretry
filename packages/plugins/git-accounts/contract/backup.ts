/**
 * The optional backup of project settings (owner Q6): "local + optional backup to ONE private repo per account/org. Secrets
 * never go in it; org refusal means backup stays off."
 *
 * Off by default. A person turns it on, per (account, owner): the account's own login, or an organisation the account's
 * projects push to. Ferretry then keeps `<owner>/ferretry-backup` (private, made with the account's own token) holding one
 * settings file per project and nothing else. NOTHING HERE CAN CARRY A TOKEN OR A KEY: every object is strict.
 */
import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { GitAccountIdSchema, GitLoginSchema } from './wire.ts';

/** The repository Ferretry keeps under the owner. One name, so a restore on another machine finds it. */
export const BACKUP_REPO_NAME = 'ferretry-backup';
/** The file that says "a Ferretry backup": a repo of that name without it is somebody else's, and is never written to. */
export const BACKUP_MARKER_PATH = '.ferretry-backup';
export const BACKUP_MARKER_TEXT =
  'ferretry-backup 1\nThis repository is kept by Ferretry. It holds project settings files only, never a token or a key.\n';
export const BACKUP_README_PATH = 'README.md';
export const BACKUP_README_TEXT = `# Ferretry backup

This private repository is kept by [Ferretry](https://github.com/kirinnee/ferretry). It is a copy of the settings of your
projects, so a new machine can bring them back.

- \`projects/<name>-<id>.yaml\`: one file per project (its name, folders, repositories and defaults).
- It never holds a token, a key or a secret. If you find one here, delete it and tell us.

Ferretry writes to this repository by itself. Edits made here by hand may be overwritten.
`;
/** Where one project's file lives, and the folder the restore reads. */
export const BACKUP_PROJECTS_FOLDER = 'projects';
/** The most project files a restore offers (a bound on what one repository can make a machine read). */
export const BACKUP_MAX_PROJECTS = 200;
/** One backup file is small (a project of 500 repositories and 500 more from elsewhere is a few hundred KB); a bigger one is not ours. */
export const BACKUP_FILE_MAX_BYTES = 1024 * 1024;
/**
 * The most our own GitHub door lets out as ONE request body (JSON characters). A backup file is written as a blob inside such a body, so
 * the line for WRITING is this one, measured on the body the write really sends; the 1 MiB line above is only what a restore will read.
 * One fact: the door (daemon/lib/service.ts) takes its limit from here.
 */
export const GITHUB_DOOR_BODY_MAX_CHARS = 256 * 1024;
/** The request body the backup sends to create one file's blob. */
export const blobBody = (text: string) => ({ content: text, encoding: 'utf-8' }) as const;
/** Whether one file would pass the door when written. */
export const fitsTheDoor = (text: string): boolean =>
  JSON.stringify(blobBody(text)).length <= GITHUB_DOOR_BODY_MAX_CHARS;
/** The remotes a restore names for one project: every repository it can hold. */
export const BACKUP_MAX_REMOTES = 1000;
/** A change is written this long after the last one, so a burst of edits is one commit. */
export const BACKUP_DEBOUNCE_MS = 60_000;
/** After GitHub asks to wait (a limit), the next try. */
export const BACKUP_RETRY_MS = 15 * 60_000;

/** `<first 8 of the project id>`: what a file name and a removal note carry. */
export const BackupShortIdSchema = z.string().regex(/^[0-9a-f]{8}$/u);

/** The state of one (account, owner) pair. `enabled` is the person's switch; `refused` is why it could not be turned on. */
export const BackupTargetRecordSchema = z.strictObject({
  account: GitAccountIdSchema,
  owner: GitLoginSchema,
  enabled: z.boolean(),
  /** One plain sentence: why this owner's backup stays off (GitHub refused to make the repository, or one of that name is not ours). */
  refused: z.string().min(1).max(300).optional(),
  /** The last run's one-sentence problem; cleared by the next good run. */
  problem: z.string().min(1).max(300).optional(),
  /** Ferretry made the repository (it may write the marker into a repository that has none yet). */
  createdByUs: z.literal(true).optional(),
  lastBackupAt: z.iso.datetime().optional(),
  /** Projects removed on this machine whose file leaves the repository at the next commit. */
  removals: z.array(BackupShortIdSchema).max(256).default([]),
});
export type BackupTargetRecord = z.infer<typeof BackupTargetRecordSchema>;

/** `state/git-accounts/backup.json`: public facts only (ids, owners, switches, times). */
export const GitBackupFileSchema = z.strictObject({
  format: z.literal(1),
  targets: z.array(BackupTargetRecordSchema).max(128),
});
export type GitBackupFile = z.infer<typeof GitBackupFileSchema>;

export const GitBackupState = defineState({
  name: 'backup',
  path: 'backup.json',
  store: 'json',
  format: 1,
  schema: GitBackupFileSchema,
  // 128 targets of a few hundred bytes and at most 256 short ids each, with room.
  maxBytes: 1024 * 1024,
});

/** What a screen draws for one owner of an account. */
export const BackupTargetViewSchema = z.strictObject({
  owner: GitLoginSchema,
  /** The account's own login, or an organisation. */
  kind: z.enum(['user', 'org']),
  enabled: z.boolean(),
  /** `<owner>/ferretry-backup`, the place it is kept. */
  repo: z.string().min(1).max(200),
  /** How many of this machine's projects would be in it. */
  projects: z.number().int().min(0),
  lastBackupAt: z.iso.datetime().optional(),
  refused: z.string().min(1).max(300).optional(),
  problem: z.string().min(1).max(300).optional(),
});
export type BackupTargetView = z.infer<typeof BackupTargetViewSchema>;

/** `GET /v1/git-accounts/:id/backup`. */
export const BackupStatusSchema = z.strictObject({
  account: GitAccountIdSchema,
  targets: z.array(BackupTargetViewSchema).max(64),
});
export type BackupStatus = z.infer<typeof BackupStatusSchema>;

/** `PUT /v1/git-accounts/:id/backup/:owner`. */
export const BackupSwitchRequestSchema = z.strictObject({ enabled: z.boolean() });
export type BackupSwitchRequest = z.infer<typeof BackupSwitchRequestSchema>;

/** The answer to a switch: the target as it now stands, and a sentence that says what happened to the repository on GitHub. */
export const BackupSwitchAnswerSchema = z.strictObject({
  target: BackupTargetViewSchema,
  said: z.string().min(1).max(300),
});
export type BackupSwitchAnswer = z.infer<typeof BackupSwitchAnswerSchema>;

/** One project a backup holds, as the restore offer lists it. */
export const BackupOfferedProjectSchema = z.strictObject({
  id: z.uuid(),
  name: z.string().min(1).max(200),
  /** `~/…` for a folder under the home. */
  folder: z.string().min(1).max(4096),
  /** `here`: already on this machine. `ready`: the folder exists, so it can be registered. `folder-missing`: clone it first. */
  state: z.enum(['here', 'ready', 'folder-missing']),
  /** The repositories' remotes, so a missing folder can be cloned. */
  remotes: z.array(z.string().min(1).max(2048)).max(BACKUP_MAX_REMOTES),
});
export type BackupOfferedProject = z.infer<typeof BackupOfferedProjectSchema>;

export const BackupOfferSchema = z.strictObject({
  owner: GitLoginSchema,
  repo: z.string().min(1).max(200),
  projects: z.array(BackupOfferedProjectSchema).max(BACKUP_MAX_PROJECTS),
});
export type BackupOffer = z.infer<typeof BackupOfferSchema>;

/** `GET /v1/git-accounts/:id/backup/restore`: the backups found for this account, offered only while none of their projects is here. */
export const BackupRestoreOfferSchema = z.strictObject({
  account: GitAccountIdSchema,
  offers: z.array(BackupOfferSchema).max(64),
});
export type BackupRestoreOffer = z.infer<typeof BackupRestoreOfferSchema>;

/** `POST /v1/git-accounts/:id/backup/restore`: which projects of one owner's backup to bring back. */
export const BackupRestoreRequestSchema = z.strictObject({
  owner: GitLoginSchema,
  ids: z.array(z.uuid()).min(1).max(BACKUP_MAX_PROJECTS),
});
export type BackupRestoreRequest = z.infer<typeof BackupRestoreRequestSchema>;

export const BackupRestoreAnswerSchema = z.strictObject({
  restored: z.array(z.strictObject({ id: z.uuid(), name: z.string().min(1).max(200) })).max(BACKUP_MAX_PROJECTS),
  /** Not registered, each with its one reason (`folder not on this machine — clone first`) and the remotes to clone from. */
  skipped: z
    .array(
      z.strictObject({
        id: z.uuid(),
        name: z.string().min(1).max(200),
        reason: z.string().min(1).max(300),
        remotes: z.array(z.string().min(1).max(2048)).max(BACKUP_MAX_REMOTES),
      }),
    )
    .max(BACKUP_MAX_PROJECTS),
});
export type BackupRestoreAnswer = z.infer<typeof BackupRestoreAnswerSchema>;

/** Why a repository could not be used, in the words the screen says. One place, so the tests and the screen agree. */
export const BACKUP_WORDS = {
  notOurs: 'A repository with that name already exists and is not a Ferretry backup, so backup stays off.',
  notPrivate: 'That repository is not private any more, so Ferretry stopped writing to it.',
  creationRefused: (owner: string): string =>
    `GitHub would not let this account make a private repository under ${owner}, so backup stays off for it.`,
  keptOnTurnOff: 'Backup is off. The repository on GitHub is left as it is.',
  secretShaped: 'A file looked like it held a token or a key, so nothing was written.',
  /** Some projects could not be written; the others were. `large` / `secret` are the counts of each. */
  leftOut: (large: number, secret: number, backedUp: number): string =>
    [
      large > 0 ? `${String(large)} ${large === 1 ? 'project is' : 'projects are'} too large to back up` : undefined,
      secret > 0
        ? `${String(secret)} ${secret === 1 ? 'file looked' : 'files looked'} like ${secret === 1 ? 'it holds' : 'they hold'} a token or a key`
        : undefined,
    ]
      .filter(part => part !== undefined)
      .join(', ') + (backedUp > 0 ? '. The other projects were backed up.' : '. Nothing else was written.'),
  wait: 'GitHub asked Ferretry to wait. It will try again later.',
} as const;
