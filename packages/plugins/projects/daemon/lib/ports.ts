import type { Instant } from '@ferretry/std';
import type { ProjectInfo, ProjectsFile, ProjectTombstone } from '../../contract/index.ts';
import type { ReportProgress } from '../features/jobs/index.ts';
import type { WorktreeRepair } from './worktree-repair.ts';

/**
 * What the registry needs from the machine, as one port: the folder checks and the few git questions registering
 * asks. The real one (`adapters/folders.ts`) goes through the kernel's roots and spawn ports; tests give a map.
 */
export interface ProjectFolders {
  /** Whether `path` is an existing directory the owner may name (outside Ferretry's own home). */
  isDirectory(path: string): Promise<boolean>;
  /**
   * Whether `path` is a place the owner may name at all (the `imports` root's fence: never inside Ferretry's own home),
   * asked BEFORE anything is created or cloned there, so a refused folder is never made.
   */
  mayName(path: string): Promise<boolean>;
  /** The resolved workspace root for `path`: symlinks followed where the machine can say (git does). */
  canonical(path: string): Promise<string>;
  /** Makes one new directory (the parent must exist); refuses an existing one. */
  makeDirectory(path: string): Promise<void>;
  gitInit(path: string): Promise<void>;
  /**
   * `git clone --progress -- <url> <path>` with only the transports the address schema allows. `progress` hears git's own
   * phase and percent as it prints them. A failure throws git's own sentence, with the address taken out of it.
   */
  gitClone(url: string, path: string, progress?: ReportProgress): Promise<void>;
  /** Exclusively makes one destination and clones into its held descriptor, after judging both held folders. */
  gitCloneInto(
    url: string,
    parent: string,
    name: string,
    verdict: (real: string) => Promise<'outside' | 'private' | undefined>,
  ): Promise<void>;
  /** The repository's common directory for the work tree at `root`, or `undefined` when it is not one. */
  gitCommonDirectory(root: string): Promise<string | undefined>;
  /** The owner's home folder, resolved (no link on the way). */
  home(): Promise<string>;
  /** The daemon's own temp folder (`os.tmpdir()`), as given and resolved: a folder inside it is scratch, never a suggestion. */
  tempRoots(): Promise<readonly string[]>;
  /**
   * The address of the repository's remote (`origin`, else the first), AS WRITTEN: it may carry a token, so a caller reduces it
   * to `host/owner/name` before anything is kept or said. `undefined` when there is no remote or git cannot say.
   */
  gitRemote(root: string): Promise<string | undefined>;
  /** Sorted root commit ids, or undefined when history cannot be identified. */
  gitRootCommits(root: string): Promise<readonly string[] | undefined>;
  /**
   * Whether `root` is a real checkout of the repository whose common directory is `common`: git itself, asked at `root`,
   * names `root` as the work tree's top, the same common directory, and not a bare repository. A folder that merely
   * holds a bare repository named `.git` is not one.
   */
  isCheckout(root: string, common: string): Promise<boolean>;
  /**
   * Read-only inspection of worktrees after a move. Offer commands only for a fully verified inventory; otherwise explain each path.
   * Never executes repair: Git can rewrite every inventory entry, including an unrelated checkout at a stale path.
   * The old/new mapping also locates moved linked checkouts. A host without Git or a non-repository reports nothing.
   */
  repairWorktrees(root: string, moved?: { readonly from: string; readonly to: string }): Promise<WorktreeRepair>;
}

/** The registry file, read and updated on one serialization chain. */
export interface RegistryStore {
  /** Throws when the file is damaged: "missing" is the empty registry, "damaged" is evidence we cannot read. */
  read(): Promise<readonly ProjectInfo[]>;
  /** The deleted projects the registry remembers, newest last. Throws when the file is damaged, like `read`. */
  tombstones(): Promise<readonly ProjectTombstone[]>;
  update(change: (current: ProjectsFile) => ProjectsFile | Promise<ProjectsFile>): Promise<void>;
}

export interface RegistryClock {
  now(): Instant;
}
