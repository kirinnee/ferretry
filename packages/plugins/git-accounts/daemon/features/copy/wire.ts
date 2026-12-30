import type { AuditDraft } from '@ferretry/core-gate/contract';
import { ApiError, type KernelPorts } from '@ferretry/kernel/contract';
import type { ProjectsApi } from '@ferretry/plugin-projects/contract';
import { GIT_ACCOUNT_CODES } from '../../../contract/index.ts';
import type { GitAccountsService } from '../../lib/service.ts';
import type { ProjectKeyService } from '../project-keys/service.ts';
import { repositoryRoutes } from '../repositories/routes.ts';
import type { RepositoryService } from '../repositories/service.ts';
import { CopyDisk } from './disk.ts';
import { copyRoutes } from './routes.ts';
import { CopyService } from './service.ts';

/** The projects port, looked up at each use: with Projects off a copy says so instead of failing at boot. */
function lazyProjects(current: () => ProjectsApi | undefined): ProjectsApi {
  const need = (): ProjectsApi => {
    const projects = current();
    if (projects === undefined)
      throw new ApiError(
        503,
        'Projects is off, so nothing can be copied into a project.',
        GIT_ACCOUNT_CODES.invalidRequest,
      );
    return projects;
  };
  return {
    list: () => need().list(),
    find: id => need().find(id),
    ownershipOfFolder: folder => need().ownershipOfFolder(folder),
    register: request => need().register(request),
    remove: id => need().remove(id),
    mergeConsent: id => need().mergeConsent(id),
    homeProfileOf: id => need().homeProfileOf(id),
    settings: id => need().settings(id),
    setAccounts: (id, accounts, was) => need().setAccounts(id, accounts, was),
    folderGate: outsideHome =>
      need().folderGate?.(outsideHome) ??
      Promise.reject(new ApiError(503, 'Folders cannot be looked at.', GIT_ACCOUNT_CODES.invalidRequest)),
    adoptCopy: (id, copied, outsideHome) =>
      need().adoptCopy?.(id, copied, outsideHome) ??
      Promise.reject(new ApiError(503, 'The project cannot take the copy.', GIT_ACCOUNT_CODES.invalidRequest)),
  };
}

/** The repositories an account may see, and the copy of the ticked ones: one set of routes, one place the daemon's index wires. */
export function repositoryAndCopyRoutes(
  repositories: RepositoryService,
  kernel: Pick<KernelPorts, 'roots' | 'spawn' | 'hostFacts' | 'clock' | 'paths'>,
  accounts: GitAccountsService,
  keyService: ProjectKeyService,
  projects: { current(): ProjectsApi | undefined },
  gate: { audit(draft: AuditDraft): Promise<void> },
  platform: NodeJS.Platform = kernel.hostFacts.platform as NodeJS.Platform,
) {
  const service = new CopyService({
    accounts,
    repositories,
    projects: lazyProjects(() => projects.current()),
    keyKit: (account, project) => keyService.launchKit(account, project),
    sshPresent: async () => {
      for (const name of ['ssh', 'ssh-agent', 'ssh-add'])
        if ((await kernel.paths.which(name, { directories: [] })) === undefined) return false;
      return true;
    },
    keyPresent: (project, account) => keyService.has(project, account.id),
    loginOf: async id => (await accounts.find(id as never))?.login,
    freeKb: async folder => {
      const bytes = await kernel.hostFacts.diskFreeBytes(folder).catch(() => undefined);
      return bytes === undefined ? undefined : Math.floor(bytes / 1024);
    },
    platform,
    disk: new CopyDisk(kernel),
    newId: () => crypto.randomUUID(),
    now: () => kernel.clock.nowMs(),
  });
  return { ...repositoryRoutes(repositories), ...copyRoutes(service, async draft => await gate.audit(draft)) };
}
