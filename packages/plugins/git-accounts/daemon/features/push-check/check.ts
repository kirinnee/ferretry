import type { GitAccount, GitAccountsApi } from '../../../contract/index.ts';
import type { GitSshAnswer, GitSshRequest } from '../../../contract/ssh.ts';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import { accountForFolder, type CommonDirectory } from '../../lib/account-for-folder.ts';
import type { AccountKit } from '../launch/environment.ts';
import { gitSshInvocation, projectWriteRefusal } from './policy.ts';

export interface GitSshCheckDeps {
  readonly commonDirectory: CommonDirectory;
  readonly accounts: Pick<GitAccountsApi, 'list'>;
  readonly projects: () => Promise<readonly ProjectInfo[]>;
  readonly workFolder: (ferret: string) => Promise<string | undefined>;
  /** `ProjectKeyService.launchKit`: the one function a launch and this check both ask for the project's key; throws when it cannot be served. */
  readonly kit: (account: GitAccount['id'], project: ProjectInfo['id']) => Promise<AccountKit>;
  readonly ssh: () => Promise<string>;
}

/** The daemon chooses the project from the caller's credential, never a path/account claimed by the client. */
export class GitSshCheck {
  constructor(private readonly deps: GitSshCheckDeps) {}

  async check(ferret: string | undefined, request: GitSshRequest): Promise<GitSshAnswer> {
    const folder = ferret === undefined ? undefined : await this.deps.workFolder(ferret);
    if (folder === undefined) return { refused: 'Refused: the SSH check needs this ferret’s own project.' };
    const accounts = await this.deps.accounts.list();
    const projects = await this.deps.projects();
    const found = await accountForFolder(
      folder,
      projects,
      id => accounts.some(account => account.id === id),
      this.deps.commonDirectory,
    );
    const account = accounts.find(each => each.id === found?.account);
    const project = projects.find(each => each.id === found?.project);
    if (account === undefined || project === undefined)
      return {
        refused: 'Refused: this ferret’s project has no connected Git account. Restart it after project setup.',
      };
    const invocation = gitSshInvocation(request.argv, account.host);
    if (invocation === undefined)
      return { refused: 'Refused: only a Git remote command on the connected account’s host is allowed.' };
    if (invocation.command.write) {
      const refused = projectWriteRefusal(invocation.command.repository, project, account, accounts);
      if (refused !== undefined) return { refused };
    }
    const kit = await this.deps.kit(account.id, project.id).catch(() => undefined);
    if (kit === undefined || !kit.auth)
      return { refused: 'Refused: this project’s SSH key is unavailable. Open the Git accounts page and try again.' };
    return {
      program: await this.deps.ssh(),
      argv: [
        '-F',
        'none',
        '-o',
        'IdentitiesOnly=yes',
        '-o',
        `IdentityFile=${kit.publicKeyFile}`,
        '-o',
        `IdentityAgent=${kit.socket}`,
        '-o',
        'StrictHostKeyChecking=yes',
        '-o',
        `UserKnownHostsFile=${kit.knownHosts}`,
        '-o',
        'GlobalKnownHostsFile=none',
        ...invocation.argv,
      ],
    };
  }
}
