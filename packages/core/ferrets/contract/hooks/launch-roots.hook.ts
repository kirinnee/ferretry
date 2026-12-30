import { defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';

/** The repository a registered project records: the project's own folder and its git COMMON directory. */
export interface ProjectRepository {
  readonly folder: string;
  readonly commonDirectory: string;
  /** The same opaque group Projects supplies for new worktrees. */
  readonly worktreeGroup?: string;
}

/** The project folders a governed device may start a ferret in without terminal access (absolute paths). */
export interface LaunchRootsSource {
  roots(): Promise<readonly string[]>;
  /**
   * The repository a REGISTERED project records, found by the project's id in the registry's own records, or none (no
   * such project, or one that is no git repository). The repository worktree list asks it so a caller names a project
   * and never a path: Ferrets reads the answer, it never takes a directory from the caller.
   */
  repository?(project: string, commonDirectory?: string): Promise<ProjectRepository | undefined>;
  /**
   * Whether the registered project holding `folder` (or its real path) asks for secure browsing by default
   * (docs/browser-mode.md, "Secure mode"). `false` when no project holds it or the project says nothing.
   */
  secureBrowser?(folders: readonly string[]): Promise<boolean>;
  /**
   * The ONE project that owns `folder` by the ownership rule (`decideFolder`: the repository's project ahead of a broad one that only
   * holds the path), or `undefined` when nobody owns it, several projects are tied for it, or it is the Unfiled folder. A ferret the
   * owner starts is stamped with it (`FerretRecord.projectId`); a tie or no answer stamps nothing, which only narrows. A folder that
   * only the OWNER'S HOME project covers (somewhere below the home folder, in no repository or folder that project names itself)
   * answers `{ homeOnly: true }`: too broad to hand a project's secrets, so the start stamps nothing and says why.
   */
  projectOfFolder?(folder: string): Promise<string | HomeOnlyFolder | undefined>;
}

/** A folder covered only by the owner's home project: the ownership rule cannot tell "named by it" from "somewhere below home". */
export interface HomeOnlyFolder {
  readonly homeOnly: true;
}

/** The one key `launch.roots` is provided under. */
export const LAUNCH_ROOTS_KEY = 'projects';

/**
 * Which folders count as known projects. On the security path: what it lists decides whether a governed device's start
 * is an ordinary act or terminal access (`terminal.use`), so ONE named plugin provides it. With no provider the list is
 * empty and every governed start asks for `terminal.use` (narrower, never wider); a throw is a 503.
 */
export const LaunchRoots = defineHook('launch.roots', {
  mode: 'provide',
  key: z.literal(LAUNCH_ROOTS_KEY),
  value: z.custom<LaunchRootsSource>(),
  takers: ['projects'],
});
