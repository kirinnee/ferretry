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
   * The runtime the registered project holding `folder` (or its real path) is linked to (its `defaults.runtime`), with the
   * project's name for a sentence; `undefined` when no project holds the folder or the project names none. The ONE
   * resolver that finds the project (`projectOwningFolder`), the same as {@link secureBrowser}.
   */
  runtimeOf?(folders: readonly string[]): Promise<ProjectRuntime | undefined>;
}

/** The runtime a project is linked to, and the project's name. */
export interface ProjectRuntime {
  readonly project: string;
  readonly runtime: string;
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
