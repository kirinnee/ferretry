import type { GitAccountsApi } from '../contract/port.ts';
import type { ProjectKeyService } from './features/project-keys/service.ts';
import type { AgentSupervisor } from './features/ssh-keys/agents.ts';
import type { GitAccountsService } from './lib/service.ts';

/** What the git-accounts plugin lends to the others: the account book's calls, forwarded to the services that own them. */
export function gitAccountsProvides(
  service: GitAccountsService,
  keyService: ProjectKeyService,
  agents: AgentSupervisor,
): GitAccountsApi {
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
  };
}
