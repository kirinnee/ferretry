import path from 'node:path';
import { CAPABILITIES, grantRefusalCode, STEP_UP_REQUIRED_CODE } from '@ferretry/core-gate/contract';
import { ApiError, type CallContext, type CapabilityDemand } from '@ferretry/kernel/contract';

const FILESYSTEM_CONFIGURE: CapabilityDemand = { capability: CAPABILITIES.filesystem, axis: 'configure' };

const within = (target: string, root: string): boolean => {
  const relative = path.relative(root, target);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
};

/** Host-proved paths, never a home or a canonical path supplied by the device. */
export interface ProjectListPaths {
  readonly home: string;
  realPath(folder: string): Promise<string>;
}

/** The same request scope gates the input, rows and any move-offer/recovery work. */
export interface RepoListScope {
  readonly full: boolean;
  require(folder: string): Promise<void>;
  contains(folder: string): Promise<boolean>;
}

/**
 * Only a proved paired device gets a use-level projection, bounded by real registered roots under the owner's home.
 * Full listings and recovery retain configure. A deferred configure decision must claim a LIVE proof atomically;
 * admission's snapshot alone cannot authorize two handlers with the same zero-window proof.
 */
export async function repoListScope(
  call: CallContext,
  projectRoots: (() => Promise<readonly string[]>) | undefined,
  paths: ProjectListPaths | undefined,
  full: boolean,
): Promise<RepoListScope> {
  let configured = false;
  const configure = (required = true): void => {
    if (configured) return;
    if (call.governance === undefined)
      throw new ApiError(
        503,
        'this daemon cannot decide filesystem.configure for this repository read',
        'repo_list_gate_unavailable',
      );
    const decision = call.governance.decide(FILESYSTEM_CONFIGURE);
    if (decision.allowed && (decision.steppedUp !== true || call.claimStepUp?.() === true)) {
      configured = true;
      return;
    }
    if (!required) return;
    const stepUp = decision.allowed || decision.refusal === 'step-up-required';
    throw new ApiError(
      403,
      'reading the full worktree list or a repository outside your authorized projects needs a passkey confirmation from this device; a full project read can also recover an interrupted move',
      stepUp ? STEP_UP_REQUIRED_CODE : grantRefusalCode(decision.refusal),
      undefined,
      stepUp ? { demand: FILESYSTEM_CONFIGURE } : undefined,
    );
  };
  // Remote admin and connector credentials have no device proof: lowering the descriptor must not open a new route.
  if (full || call.credential?.tokenClass !== 'device') configure();
  // Preserve the full view for a device already authorized at configure, without prompting a use-only read.
  else if (call.presentation?.stepUp === true) configure(false);
  const roots: string[] = [];
  let home: string | undefined;
  if (!configured && paths !== undefined && path.isAbsolute(paths.home)) {
    try {
      home = await paths.realPath(paths.home);
      for (const root of await (projectRoots?.() ?? Promise.resolve([]))) {
        // Registering / or /home cannot turn an outside-home project into use-level disk mapping.
        if (!path.isAbsolute(root) || !within(path.resolve(root), path.resolve(paths.home))) continue;
        try {
          const real = await paths.realPath(root);
          if (within(real, home)) roots.push(real);
        } catch {
          // One stale registration proves nothing about that root, but cannot revoke healthy projects.
        }
      }
    } catch {
      roots.length = 0;
    }
  }
  const contains = async (folder: string): Promise<boolean> => {
    if (configured) return true;
    if (paths === undefined || home === undefined || !path.isAbsolute(folder)) return false;
    const target = path.resolve(folder);
    if (!within(target, home) || !roots.some(root => within(target, root))) return false;
    try {
      const real = await paths.realPath(folder);
      return within(real, home) && roots.some(root => within(real, root));
    } catch {
      return false;
    }
  };
  return {
    get full() {
      return configured;
    },
    contains,
    require: async folder => {
      if (!(await contains(folder))) configure();
    },
  };
}
