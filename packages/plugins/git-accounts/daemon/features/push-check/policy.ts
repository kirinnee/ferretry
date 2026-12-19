import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import type { GitAccount } from '../../../contract/index.ts';
import { remoteRepository, repositoryPath } from '../../../contract/repository.ts';

export interface GitRemoteCommand {
  readonly repository: string;
  readonly write: boolean;
}

/** The whole remote command must match. There is no shell, extra argument, escape or trailing command. */
export function gitRemoteCommand(command: string): GitRemoteCommand | undefined {
  if (/\p{Cc}/u.test(command)) return undefined;
  const pack = /^(git-receive-pack|git-upload-pack|git-upload-archive) '([^']+)'$/u.exec(command);
  if (pack !== null) {
    const repository = repositoryPath(pack[2] ?? '', true);
    return repository === undefined ? undefined : { repository, write: pack[1] === 'git-receive-pack' };
  }
  const lfs = /^(?:git-lfs-authenticate|git-lfs-transfer) ('[^']+'|[^\s'"`\\]+) (upload|download)$/u.exec(command);
  if (lfs === null) return undefined;
  const path = lfs[1] ?? '';
  const repository = repositoryPath(path.startsWith("'") ? path.slice(1, -1) : path, true);
  return repository === undefined ? undefined : { repository, write: lfs[2] === 'upload' };
}

export interface GitSshInvocation {
  readonly command: GitRemoteCommand;
  readonly argv: readonly string[];
}

/** Git adds protocol negotiation and an optional port. It cannot replace any pinned identity/host option. */
export function gitSshInvocation(argv: readonly string[], host: string): GitSshInvocation | undefined {
  let at = 0;
  const options: string[] = [];
  while (argv[at]?.startsWith('-')) {
    const flag = argv[at++];
    if (flag === '-p') {
      const port = argv[at++];
      if (port === undefined || !/^[0-9]{1,5}$/u.test(port) || Number(port) < 1 || Number(port) > 65535)
        return undefined;
      options.push('-p', port);
    } else if (flag === '-o' || flag?.startsWith('-o')) {
      const option = flag === '-o' ? argv[at++] : flag?.slice(2);
      if (
        option === undefined ||
        !/^(?:SendEnv=GIT_PROTOCOL|SetEnv=GIT_PROTOCOL=version=2|BatchMode=yes)$/iu.test(option)
      )
        return undefined;
      options.push('-o', option);
    } else if (flag === '-4' || flag === '-6') options.push(flag);
    else return undefined;
  }
  if (argv[at]?.toLowerCase() !== `git@${host.toLowerCase()}` || argv.length !== at + 2) return undefined;
  const command = gitRemoteCommand(argv[at + 1] ?? '');
  return command === undefined ? undefined : { command, argv: [...options, `git@${host}`, argv[at + 1] as string] };
}

/** A repo pin is authoritative, including a removed account. Nothing falls back to the project's default. */
export function projectWriteRefusal(
  repository: string,
  project: ProjectInfo,
  account: GitAccount,
  accounts: readonly GitAccount[],
): string | undefined {
  const matches = (project.repos ?? []).filter(repo => remoteRepository(repo.remote, account.host) === repository);
  // A repository from elsewhere names no account of its own: it pushes under the project's (first) account, as `accountForFolder` decides.
  const extra = (project.extraRepos ?? []).some(each => remoteRepository(each.remote, account.host) === repository);
  if (matches.length === 0 && extra) return undefined;
  if (matches.length === 0)
    return `Refused: ${repository} is not a repo of project ${project.name.replace(/\p{Cc}/gu, ' ').slice(0, 200)}. Add it to the project, or push from its own project.`;
  const wrong = matches.find(repo => repo.account !== undefined && repo.account !== account.id);
  if (wrong !== undefined) {
    const right = accounts.find(each => each.id === wrong.account)?.login;
    if (right === undefined)
      return `Refused: ${repository}'s pinned Git account is unavailable. Choose its account on the project page.`;
    return `Refused: ${repository} pushes as @${right}; this project is @${account.login}.`;
  }
  return undefined;
}
