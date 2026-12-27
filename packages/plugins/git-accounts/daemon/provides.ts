import { perNeeder } from '@ferretry/kernel/manifest';
import type { GitAccountsApi } from '../contract/port.ts';
import type { ProjectKeyService } from './features/project-keys/service.ts';
import { ReachService } from './features/reach/service.ts';
import type { RepositoryService } from './features/repositories/service.ts';
import type { KeyAgents } from './lib/key-agents.ts';
import type { GitAccountsService } from './lib/service.ts';

/** What the git-accounts plugin lends to the others: the account book's calls, forwarded to the services that own them. */
export function gitAccountsProvides(
  service: GitAccountsService,
  keyService: ProjectKeyService,
  agents: KeyAgents,
  repositories: Pick<RepositoryService, 'peek'>,
): GitAccountsApi {
  const reach = new ReachService({ accounts: service, peek: id => repositories.peek(id) });
  return {
    list: () => service.list(),
    api: (account, call) => service.api(account, call),
    jobLog: (account, job, options) => service.jobLog(account, job, options),
    run: (account, spec) => service.run(account, spec),
    mergePull: (account, merge) => service.mergePull(account, merge),
    enqueuePull: (account, enqueue) => service.enqueuePull(account, enqueue),
    recordKeys: (account, keys) => service.recordKeys(account, keys),
    agentSocket: (account, project) => keyService.agentSocket(account, project),
    knownHostsFile: () => agents.knownHostsFile(),
    reach: repositories => reach.reach(repositories),
  };
}

/** Every plugin that needs the port gets it; `reach` (which names logins and what each may do) goes to Projects alone. */
export function gitAccountsPerNeeder(
  service: GitAccountsService,
  keyService: ProjectKeyService,
  agents: KeyAgents,
  repositories: Pick<RepositoryService, 'peek'>,
) {
  const api = gitAccountsProvides(service, keyService, agents, repositories);
  return perNeeder((needer): GitAccountsApi => (needer.id === 'projects' ? api : { ...api, reach: undefined }));
}
