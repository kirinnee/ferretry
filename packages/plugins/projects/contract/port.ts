import { definePort, defineEvent } from '@ferretry/kernel/contract';
import type { Result } from '@ferretry/std';
import { z } from 'zod';
import type { ProjectId, ProjectInfo, ProjectRefusal, ProjectRegistration, RegisterProjectRequest } from './wire.ts';
import type { ProjectSettings } from './settings.ts';
import { ProjectIdSchema } from './wire.ts';
import type { MergeConsentSetting } from './settings.ts';

/** A folder's project and Git identity, read together ({@link ProjectsApi.ownershipOfFolder}). */
export interface FolderOwnership {
  readonly project: ProjectInfo | undefined;
  readonly commonDirectory: string | undefined;
  /** The link-resolved home folder the ownership table judged the home project by; `undefined` when it was not read. */
  readonly home?: string | undefined;
}

/**
 * The project list, read and written through one port (§2.3). Board and the project pickers read it; the folder a
 * ferret may open is NOT decided here, it is checked by the core (`WorkFolders`).
 */
export interface ProjectsApi {
  /** Every registered project, oldest first. */
  list(): Promise<readonly ProjectInfo[]>;
  find(id: ProjectId): Promise<ProjectInfo | undefined>;
  /**
   * What a folder is, from ONE read of the registry and ONE read of the folder's Git: the project it is in by the one resolver
   * (`projectOwningFolder`: the project that owns its repository ahead of a broad one that only contains it; `undefined` when
   * none does) and the folder's own Git common directory (`undefined` outside a repository or when Git cannot be read). A caller
   * that needs the owner AND the repository (Pulls picks the repository row by it) reads both from here, never by asking twice.
   */
  ownershipOfFolder(folder: string): Promise<FolderOwnership>;
  /**
   * Registers a folder. A folder (or git repository) already registered answers with the record that is already
   * there (the daemon's own dedupe), so the call is idempotent.
   */
  register(request: RegisterProjectRequest): Promise<Result<ProjectRegistration, ProjectRefusal>>;
  remove(id: ProjectId): Promise<Result<ProjectInfo, ProjectRefusal>>;
  /**
   * What the project's settings say about a ferret merging a pull request (`ask` when nothing is written, or the project
   * is not known). The one place another plugin may read a project's settings file through, because a plugin reads only
   * its own config.
   */
  mergeConsent(id: ProjectId): Promise<MergeConsentSetting>;
  /**
   * The browser profile (a name Browsers knows) this project's ferrets sign in from; `undefined` when the project names none, or is
   * not known: the machine's default profile. Read-only, so Browsers and Accounts can follow it without reading the settings file.
   */
  homeProfileOf(id: ProjectId): Promise<string | undefined>;
  /** A project's own settings file (`config/projects/<id>.yaml`), parsed; `undefined` when it has none. Read-only: for the optional backup. */
  settings(id: ProjectId): Promise<ProjectSettings | undefined>;
  /**
   * Replaces the git accounts a project links (ids, in order). A link only; nothing asks whether the account exists. With `was`, ONLY IF the
   * project still links exactly those (compared inside the same serial update that writes): else nothing is written and the refusal is `changed`.
   */
  setAccounts(
    id: ProjectId,
    accounts: readonly string[],
    was?: readonly string[],
  ): Promise<Result<ProjectInfo, ProjectRefusal>>;
  /**
   * The folder explorer's gate for one request (Git accounts' copy reads the NAMES in a folder through it, and holds a folder
   * for a write only after its `verdict` accepts it). `outsideHome` is the caller's own decision for a place outside the home
   * (`outsideHomeGate`), asked once before anything outside is touched. Optional: a daemon without a machine has none.
   */
  folderGate?(outsideHome?: () => Promise<void>): Promise<FolderGate>;
  /**
   * A repository was copied into the project's folder at `path` (relative, `.` = the folder itself): the folder is scanned once, as
   * a person's scan would, so the repository is a row of the project; `account` (an id) is pinned on that row ONLY when given.
   * Answers a refusal when the project is gone or the scan did not find the repository at `path`.
   */
  adoptCopy?(
    id: ProjectId,
    copied: { readonly path: string; readonly account?: string },
    /** REQUIRED: the caller's own outside-the-home decision (`outsideHomeGate`). Without one the copy is refused, never allowed. */
    outsideHome: () => Promise<void>,
  ): Promise<Result<ProjectInfo, ProjectRefusal>>;
}

export const ProjectsPort = definePort<ProjectsApi>('projects');

/** Wake-ups, published after the write landed (§7.4). The truth is `ProjectsApi.list()`. */
export const ProjectRegistered = defineEvent('projects.registered', z.strictObject({ id: ProjectIdSchema }));
export const ProjectRemoved = defineEvent('projects.removed', z.strictObject({ id: ProjectIdSchema }));
/** A project's record or settings file changed in a way a copy of it should follow (a rename, repositories, accounts, defaults), published after the write landed. */
export const ProjectChanged = defineEvent('projects.changed', z.strictObject({ id: ProjectIdSchema }));
/** A project's linked accounts changed (set, replaced or cleared), published after the write landed. Git accounts keys a project's SSH key to them. */
export const ProjectAccountsChanged = defineEvent('projects.accounts-changed', z.strictObject({ id: ProjectIdSchema }));

/**
 * Insights seam, DECLARED with no implementation (r9 B5; "a later phase"): what a project could tell about its pull
 * requests, repositories and branches once a source for it is built (track E). Nothing in this plugin implements or calls
 * it; a later unit provides the implementation.
 */
export interface ProjectInsightsSource {
  /** Free-form, source-defined facts about one project; the shape is that phase's to decide. */
  insights(project: ProjectInfo): Promise<unknown>;
}

/**
 * A folder held open for READING NAMES (the folder explorer's own object, as another plugin may see it): what is in it, what is at
 * one name (a link never followed), which disk it is on. A held folder keeps its descriptor, so nothing is read by its name twice.
 */
export interface FolderNamesView {
  /** The real path of the object held (links resolved). */
  readonly real: string;
  entries(limit: number): Promise<
    | {
        readonly entries: readonly { readonly name: string; readonly kind: 'file' | 'directory' }[];
        readonly more: boolean;
      }
    | undefined
  >;
  lookup(name: string): Promise<'missing' | 'link' | 'present'>;
  device(rel: string): Promise<string | undefined>;
  close(): Promise<void>;
}

/** The explorer's verdict on a real folder path (`undefined` accepts it). Asked on the real path, never on a spelling. */
export type FolderGateVerdict = (real: string) => Promise<'outside' | 'private' | undefined>;

/** The folder explorer's gate for ONE request: the verdict, and a folder held open only when the verdict accepts it. */
export interface FolderGate {
  readonly verdict: FolderGateVerdict;
  open(
    path: string,
  ): Promise<
    | { readonly ok: true; readonly folder: FolderNamesView }
    | { readonly ok: false; readonly reason: 'refused' | 'not_folder' | 'outside' | 'private' }
  >;
}
