import { definePort, defineEvent } from '@ferretry/kernel/contract';
import type { Result } from '@ferretry/std';
import { z } from 'zod';
import type { ProjectId, ProjectInfo, ProjectRefusal, ProjectRegistration, RegisterProjectRequest } from './wire.ts';
import { ProjectIdSchema } from './wire.ts';
import type { MergeConsentSetting } from './settings.ts';

/**
 * The project list, read and written through one port (§2.3). Board and the project pickers read it; the folder a
 * ferret may open is NOT decided here, it is checked by the core (`WorkFolders`).
 */
export interface ProjectsApi {
  /** Every registered project, oldest first. */
  list(): Promise<readonly ProjectInfo[]>;
  find(id: ProjectId): Promise<ProjectInfo | undefined>;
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
}

export const ProjectsPort = definePort<ProjectsApi>('projects');

/** Wake-ups, published after the write landed (§7.4). The truth is `ProjectsApi.list()`. */
export const ProjectRegistered = defineEvent('projects.registered', z.strictObject({ id: ProjectIdSchema }));
export const ProjectRemoved = defineEvent('projects.removed', z.strictObject({ id: ProjectIdSchema }));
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
