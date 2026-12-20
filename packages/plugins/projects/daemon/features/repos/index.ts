import type { KernelPorts, RouteHandler } from '@ferretry/kernel/contract';
import type { ProjectId } from '../../../contract/index.ts';
import type { ProjectFolders } from '../../lib/ports.ts';
import type { ProjectJobs } from '../jobs/index.ts';
import type { ProjectRegistry } from '../../lib/registry.ts';
import { kernelBrowser } from '../folders/adapter.ts';
import { sshHostOf } from './ssh-alias.ts';
import type { MoveConfirmations } from '../folders/moved.ts';
import { moveRoute } from './move.ts';
import { accountsRoute, addExtraRoute, cloneRoute, removeExtraRoute, reposRoute, scanJobRoute } from './routes.ts';
import type { ScanDeps } from './scan.ts';

/** The scan the real daemon runs: B6's folder port, `ssh -G` for nicknames and the folders port's root commits. */
export const machineScan = (
  kernel: Pick<KernelPorts, 'roots' | 'paths' | 'spawn'>,
  folders: ProjectFolders,
): ScanDeps => ({
  browser: kernelBrowser(kernel),
  hostOf: sshHostOf(kernel.spawn),
  rootCommits: folders.gitRootCommits,
});

/**
 * The routes that make a project hold many repositories and several accounts: the scan, the clone of another one into
 * the project, and the account links. `scan` is the one thing a test replaces; the real one reads through B6's folder port
 * and the kernel's `imports` root (no `.git/config` is read by name: it is read through the held folder).
 */
export function reposRoutes(
  kernel: Pick<KernelPorts, 'roots' | 'paths' | 'spawn'>,
  registry: ProjectRegistry,
  folders: ProjectFolders,
  scan: ScanDeps = machineScan(kernel, folders),
  listChanged: ((id: ProjectId) => void) | undefined,
  jobs: ProjectJobs,
  confirmations?: MoveConfirmations,
): Readonly<
  Record<
    | 'GET /v1/projects/:id/repos'
    | 'POST /v1/projects/:id/repos/scan'
    | 'POST /v1/projects/:id/repos'
    | 'PUT /v1/projects/:id/accounts'
    | 'POST /v1/projects/:id/repos/extra'
    | 'DELETE /v1/projects/:id/repos/extra'
    | 'POST /v1/projects/:id/move',
    RouteHandler
  >
> {
  return {
    'GET /v1/projects/:id/repos': reposRoute(registry, scan, listChanged),
    'POST /v1/projects/:id/repos/scan': scanJobRoute(registry, scan, jobs, listChanged),
    'POST /v1/projects/:id/repos': cloneRoute(registry, folders, scan, listChanged),
    'PUT /v1/projects/:id/accounts': accountsRoute(registry),
    'POST /v1/projects/:id/repos/extra': addExtraRoute(registry, listChanged, folders),
    'DELETE /v1/projects/:id/repos/extra': removeExtraRoute(registry, listChanged),
    'POST /v1/projects/:id/move': moveRoute(registry, scan, folders, listChanged, undefined, confirmations),
  };
}
