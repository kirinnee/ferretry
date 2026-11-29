import path from 'node:path';
import { CAPABILITIES, grantRefusalCode, STEP_UP_REQUIRED_CODE } from '@ferretry/core-gate/contract';
import { ApiError, type CallContext, type CapabilityDemand } from '@ferretry/kernel/contract';

const FILESYSTEM_CONFIGURE: CapabilityDemand = { capability: CAPABILITIES.filesystem, axis: 'configure' };

const within = (target: string, root: string): boolean => {
  const base = path.posix.normalize(root).replace(/\/+$/u, '');
  return target === base || target.startsWith(`${base}/`);
};

/** Whether a caller-named common directory lies inside a folder the owner registered as a project. */
const insideRegisteredProject = (commonDirectory: string, roots: readonly string[]): boolean => {
  if (!path.posix.isAbsolute(commonDirectory)) return false;
  const target = path.posix.normalize(commonDirectory);
  return roots.some(root => path.posix.isAbsolute(root) && within(target, root));
};

/**
 * THE ONE LISTING THAT STILL ASKS: a repository the caller names BY PATH.
 *
 * `GET /v1/worktrees/repo` is a read of paths, branches and heads, so the route declares `filesystem.use`. Two of its three
 * forms prove the repository from the daemon's own project registry (a project id, or a registered common directory), so
 * a caller can never steer them at the disk. The third takes a path from the caller: inside a registered project's folder
 * it reads only what the project page already shows (`use`), and anywhere else it maps any repository on the machine, which
 * is `filesystem.configure` (a passkey for a remote device), the same axis as browsing outside the home folder. A roots list
 * that cannot be read is NOT "inside": the stricter answer applies.
 */
export async function repoListByPathGate(
  call: CallContext,
  commonDirectory: string,
  projectRoots: (() => Promise<readonly string[]>) | undefined,
): Promise<void> {
  const roots = await (projectRoots?.() ?? Promise.resolve([] as readonly string[])).catch(
    () => [] as readonly string[],
  );
  if (insideRegisteredProject(commonDirectory, roots)) return;
  if (call.governance === undefined)
    throw new ApiError(
      503,
      'this daemon cannot decide filesystem.configure for a repository named by path',
      'repo_list_gate_unavailable',
    );
  const decision = call.governance.decide(FILESYSTEM_CONFIGURE);
  if (decision.allowed) {
    if (decision.steppedUp === true) call.spendStepUp?.();
    return;
  }
  const stepUp = decision.refusal === 'step-up-required';
  throw new ApiError(
    403,
    'reading the worktrees of a repository that is not one of your projects needs a passkey confirmation from this device, because it can look at any repository on this machine',
    stepUp ? STEP_UP_REQUIRED_CODE : grantRefusalCode(decision.refusal),
    undefined,
    stepUp ? { demand: FILESYSTEM_CONFIGURE } : undefined,
  );
}
