/**
 * What goes into the backup repository, built by ONE allow-list function. A project becomes one YAML document made from the
 * keys named here and nothing else; the document is then parsed against a strict schema, so a key added to a project record
 * tomorrow cannot reach GitHub until somebody names it here and in the test.
 *
 * NEVER in it: a token, a key (private or public half), a `${secret:…}` value, a sealed store, the audit log, anything under
 * `state/` that is not a project record. The secret-shape scan below is a second wall, not the first.
 */
import { posix } from 'node:path';
import { documentYaml, readConfigText } from '@ferretry/std/yaml';
import {
  MAX_EXTRA_REPOS,
  MAX_PROJECT_REPOS,
  ProjectIdSchema,
  ProjectRepoSchema,
  ProjectSettingsSchema,
  type ProjectInfo,
  type ProjectSettings,
} from '@ferretry/plugin-projects/contract';
import { z } from 'zod';
import {
  BACKUP_FILE_MAX_BYTES,
  fitsTheDoor,
  BACKUP_MARKER_PATH,
  BACKUP_MARKER_TEXT,
  BACKUP_PROJECTS_FOLDER,
  BACKUP_README_PATH,
  BACKUP_README_TEXT,
} from '../../../contract/index.ts';

/** The document's keys, by level. The test fails when the output holds a key that is not listed. */
export const BACKUP_ALLOWED_KEYS = {
  document: ['format', 'project', 'settings'],
  project: ['id', 'name', 'folder', 'accounts', 'repos', 'extraRepos'],
  repo: ['path', 'remote', 'provider', 'checkouts', 'account'],
  extraRepo: ['folder'],
  settings: ['defaults', 'setup'],
  defaults: ['runtime'],
  setup: ['completedAt'],
} as const;

/** A repository as the backup holds it: the project record's own, without the local SSH nickname (`via`). */
const BackupRepoSchema = ProjectRepoSchema.omit({ via: true });

const BackupDocumentSchema = z.strictObject({
  format: z.literal(1),
  project: z.strictObject({
    id: ProjectIdSchema,
    name: z.string().min(1).max(200),
    /** `~/…` when the folder is under the home, else the folder as it is. */
    folder: z.string().min(1).max(4096),
    accounts: z.array(z.string().min(1).max(128)).max(32).optional(),
    repos: z.array(BackupRepoSchema).max(MAX_PROJECT_REPOS).optional(),
    /** Repositories from elsewhere, by folder (`~/…` or absolute). */
    extraRepos: z
      .array(z.strictObject({ folder: z.string().min(1).max(4096) }))
      .max(MAX_EXTRA_REPOS)
      .optional(),
  }),
  settings: ProjectSettingsSchema.optional(),
});
export type BackupDocument = z.infer<typeof BackupDocumentSchema>;

/** The home-relative spelling of a folder: `~/work/x`, or the folder itself when it is outside the home. */
export function tildePath(folder: string, home: string): string {
  const base = home.replace(/\/+$/u, '');
  if (folder === base) return '~';
  return folder.startsWith(`${base}/`) ? `~/${folder.slice(base.length + 1)}` : folder;
}

/** Back to a folder on this machine; `undefined` for a spelling that could climb out of the home. */
export function expandPath(spelled: string, home: string): string | undefined {
  if (spelled === '~') return home;
  if (spelled.startsWith('~/')) {
    const rest = spelled.slice(2);
    if (rest.split('/').some(part => part === '..' || part === '.' || part === '')) return undefined;
    return posix.join(home, rest);
  }
  return spelled.startsWith('/') && !spelled.split('/').includes('..') ? spelled : undefined;
}

/** `<slug>-<id8>`: readable and unique; the slug is plain lowercase so it is safe in a path. */
export function backupFileName(project: Pick<ProjectInfo, 'id' | 'name'>): string {
  const slug =
    project.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, '-')
      .replace(/^-+|-+$/gu, '')
      .slice(0, 40)
      .replace(/-+$/u, '') || 'project';
  return `${BACKUP_PROJECTS_FOLDER}/${slug}-${project.id.slice(0, 8)}.yaml`;
}

/** The one place a project record becomes a backup document: every key is named. */
export function backupDocument(
  project: ProjectInfo,
  settings: ProjectSettings | undefined,
  home: string,
): BackupDocument {
  const repos = (project.repos ?? []).map(repo => ({
    path: repo.path,
    ...(repo.remote === undefined ? {} : { remote: repo.remote }),
    ...(repo.provider === undefined ? {} : { provider: repo.provider }),
    ...(repo.checkouts === undefined ? {} : { checkouts: repo.checkouts }),
    ...(repo.account === undefined ? {} : { account: repo.account }),
  }));
  const extra = (project.extraRepos ?? []).map(each => ({ folder: tildePath(each.path, home) }));
  const kept: ProjectSettings = {
    ...(settings?.defaults?.runtime === undefined ? {} : { defaults: { runtime: settings.defaults.runtime } }),
    ...(settings?.setup?.completedAt === undefined ? {} : { setup: { completedAt: settings.setup.completedAt } }),
  };
  return BackupDocumentSchema.parse({
    format: 1,
    project: {
      id: project.id,
      name: project.name,
      folder: tildePath(project.path, home),
      ...(project.accounts === undefined || project.accounts.length === 0 ? {} : { accounts: [...project.accounts] }),
      ...(repos.length === 0 ? {} : { repos }),
      ...(extra.length === 0 ? {} : { extraRepos: extra }),
    },
    ...(Object.keys(kept).length === 0 ? {} : { settings: kept }),
  });
}

const HEADER = ['Ferretry project backup. A copy of this project’s settings. No token or key is ever stored here.'];

export function backupYaml(document: BackupDocument): string {
  return `${documentYaml(document as unknown as Record<string, unknown>, HEADER)}\n`;
}

/**
 * Text shapes of a token or a key. A file holding any of them is never written: the check reads the whole text (names
 * included), says which FILE, and never quotes the match.
 */
const SECRET_SHAPES: readonly RegExp[] = [
  /ghp_[A-Za-z0-9]/u,
  /github_pat_[A-Za-z0-9]/u,
  /\bgh[ousr]_[A-Za-z0-9]{8}/u,
  /-----BEGIN/u,
  /ssh-(?:ed25519|rsa|dss)\s/u,
  /ecdsa-sha2-/u,
  /\$\{secret:/u,
];

/** Whether the text looks like it holds a token, a key or a secret reference. */
export const looksSecret = (text: string): boolean => SECRET_SHAPES.some(shape => shape.test(text));

/** A file of the backup: its path in the repository and its text. */
type BackupFileSet = ReadonlyMap<string, string>;

export type BackupBuild = { readonly ok: true; readonly files: BackupFileSet; readonly left: BackupLeftOut };

/** The projects one build could not write: each one only stops itself, never the others. */
interface BackupLeftOut {
  readonly large: readonly string[];
  readonly secret: readonly string[];
}

/** The whole file set for one target: the marker, the README and one document per project. A project whose file looks like a secret or is too large is left out and named (never the match); the others are still built. */
export function buildBackup(
  projects: readonly { readonly project: ProjectInfo; readonly settings: ProjectSettings | undefined }[],
  home: string,
): BackupBuild {
  const files = new Map<string, string>([
    [BACKUP_MARKER_PATH, BACKUP_MARKER_TEXT],
    [BACKUP_README_PATH, BACKUP_README_TEXT],
  ]);
  const large: string[] = [];
  const secret: string[] = [];
  for (const { project, settings } of projects) {
    const path = backupFileName(project);
    const text = backupYaml(backupDocument(project, settings, home));
    if (looksSecret(text)) secret.push(path);
    else if (Buffer.byteLength(text) > BACKUP_FILE_MAX_BYTES || !fitsTheDoor(text)) large.push(path);
    else files.set(path, text);
  }
  return { ok: true, files, left: { large, secret } };
}

/** One backup file read back. `undefined` for a file that is not a document of ours (it is skipped, never trusted). */
export function readBackupDocument(text: string): BackupDocument | undefined {
  if (Buffer.byteLength(text) > BACKUP_FILE_MAX_BYTES) return undefined;
  const read = readConfigText(text);
  if (!read.ok) return undefined;
  const parsed = BackupDocumentSchema.safeParse(read.read.value);
  return parsed.success ? parsed.data : undefined;
}
