import type { GitReadMetadata } from '@ferretry/kernel/contract';

/**
 * A directory a child is to be started in, held OPEN rather than named.
 *
 * `install` puts the already-open directory in place as the working directory of the runtime itself and
 * returns the undo. A child started while it is installed inherits it, so no name is resolved between
 * the walk that proved containment and the tree the child reads — which is the only way to hand a
 * descriptor to Git, a capability that speaks nothing but paths.
 *
 * INSTALLING IT IS GLOBAL, so the contract is narrow and absolute: a caller must install, start the
 * child, and release WITHOUT awaiting in between. A bracket that spans an await is visible to every
 * other request in flight and is a bug in the caller, not a tunable.
 */
export interface PinnedWorkingDirectory {
  /** Where the pin resolves to right now. Diagnostics and messages only — never reopened. */
  readonly describe: string;
  /** Installs the held directory and returns its undo, both synchronous. */
  install(): () => void;
}

/**
 * Where a Git child runs: a NAME, or a directory held open.
 *
 * Worktree orchestration may use names while gathering non-destructive evidence, but every final
 * create/remove spawn uses a pin. The working-tree viewer uses pins for every Git read for the same
 * reason: a name is only a claim about the past.
 */
export type GitWorkingDirectory = string | PinnedWorkingDirectory;

/** The minimal held-directory capability a worktree mutation needs. */
interface PinnedWorktreeDirectory {
  /** Realpath of the object that was actually opened, for identity comparison only. */
  readonly rootReal: string;
  readonly identity?: string;
  /** The held object in the form the Git runner can inherit. */
  readonly policyCwd: GitWorkingDirectory;
  close(): Promise<void>;
}

/** Opens and holds the exact directory a final Git mutation will run against. */
export interface WorktreeDirectoryPinner {
  pin(cwd: string): Promise<PinnedWorktreeDirectory>;
}

export interface GitInvocation {
  readonly gitMetadata?: GitReadMetadata;
  readonly signal?: AbortSignal;
  readonly args: readonly string[];
  /**
   * Working directory for the child.
   *
   * A caller reached from HTTP MUST pass a {@link PinnedWorkingDirectory} rather than a configured
   * pathname, for the reason spelled out there.
   *
   * ABSENT only for a read that names its repository with `--git-dir` and so needs no folder (the repository listing).
   */
  readonly cwd?: GitWorkingDirectory;
  readonly timeoutMs?: number;
  readonly maxStdoutBytes?: number;
  /** Bytes piped to stdin. Used by the commands that take a NUL-separated batch of paths that way. */
  readonly stdin?: Uint8Array;
  /**
   * Whether pathspecs are forced literal. Defaults to true.
   *
   * Off only for `check-ignore`, which errors on `literal` pathspec magic. A caller that turns it off must
   * defuse the magic itself — `./`-prefixing every path is how this repository does it.
   */
  readonly literalPathspecs?: boolean;
  /**
   * The command may see the owner's global Git config (`GIT_CONFIG_GLOBAL` is not closed). Only `git config --global
   * --get core.excludesFile` asks for it: a read of one value that runs nothing (`contract/tree-git.ts`).
   */
  readonly readsGlobalConfig?: true;
}

export interface GitExecution {
  readonly exitCode: number;
  readonly stdout: Uint8Array;
  readonly stderr: string;
  readonly stdoutTruncated: boolean;
  readonly stderrTruncated: boolean;
  readonly timedOut: boolean;
}

/** The only process capability available to worktree orchestration. */
export interface GitRunner {
  run(invocation: GitInvocation): Promise<GitExecution>;
}

export type WorktreeFileType = 'directory' | 'file' | 'symlink' | 'other' | 'missing';

export interface WorktreeFileSystem {
  /** Direct entry names only, without following a link; used to prove private ref namespaces empty. */
  listDirectory(target: string): Promise<readonly string[]>;
  restoreQuarantine(
    quarantine: string,
    target: string,
    expectedIdentity: string,
    beforeRename: () => Promise<void>,
  ): Promise<void>;
  /** One metadata file, removed by identity through the root (never recursively). */
  removeFile(target: string, beforeDelete: () => Promise<void>): Promise<void>;
  directoryIdentity(target: string): Promise<string | undefined>;
  /** `permit` (here and on `removeTree`): synchronous, the last thing before each system call; throwing stops the act there. */
  quarantineRename(
    target: string,
    quarantine: string,
    expectedIdentity: string,
    beforeRename?: () => Promise<void>,
    requireExclusive?: true,
    permit?: () => void,
  ): Promise<void>;
  removeTree(
    target: string,
    expectedIdentity: string,
    beforeDelete?: (relativePath?: string) => Promise<void>,
    /** A continuation of a removal whose whole tree was already inspected: only the per-folder proofs repeat. */
    resumed?: true,
    permit?: () => void,
    /** Actual deletion receipt; '' means this identity-bound root was removed. */
    afterDelete?: (relativePath: string) => Promise<void>,
  ): Promise<'deleted' | 'already_missing'>;
  makeDirectory(target: string, mode: number): Promise<void>;
  realPath(target: string): Promise<string>;
  type(target: string): Promise<WorktreeFileType>;
  readText(target: string): Promise<string>;
  writeText(target: string, content: string, mode: number): Promise<void>;
}

export interface WorktreeClock {
  nowIso(): string;
}
