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

/**
 * A ferret can clone anything into its folder, so a clone alone opens no push: only the person's look at the project's page takes it in
 * (owner's rule: a ferret writes in the project's own repositories). A second clone of a repository the project has is that repository.
 */
const notInProject = (repository: string, name: string): string => {
  const project = name.replace(/\p{Cc}/gu, ' ').slice(0, 200);
  return `Refused: ${repository} is not a repo of project ${project}. The person can add it: Projects, ${project}, Settings, Repos, Scan again. Every ferret of the project may then push to it.`;
};

/**
 * A write goes out as the TARGET repository's account: its explicit pin, else its project's default (first linked) account. A
 * pin is authoritative, including a removed account. The ferret's own account (the one its checkout resolved to, which a
 * sibling checkout pinned elsewhere makes a different one) is only what is being compared: a write as any other account is refused.
 */
export function projectWriteRefusal(
  repository: string,
  project: ProjectInfo,
  account: GitAccount,
  accounts: readonly GitAccount[],
): string | undefined {
  const matches = (project.repos ?? []).filter(repo => remoteRepository(repo.remote, account.host) === repository);
  const standing = project.accounts?.[0];
  // A repository from elsewhere names no account of its own: it writes as the project's default account.
  const extra = (project.extraRepos ?? []).some(each => remoteRepository(each.remote, account.host) === repository);
  if (matches.length === 0 && !extra) return notInProject(repository, project.name);
  const expected = [
    ...matches.map(repo => ({ id: repo.account ?? standing, pinned: repo.account !== undefined })),
    ...(extra ? [{ id: standing, pinned: false }] : []),
  ];
  const wrong = expected.find(each => each.id !== undefined && each.id !== account.id);
  if (wrong?.id === undefined) return undefined;
  const right = accounts.find(each => each.id === wrong.id)?.login;
  if (right === undefined)
    return wrong.pinned
      ? `Refused: ${repository}'s pinned Git account is unavailable. Choose its account on the project page.`
      : `Refused: ${repository}'s project account is unavailable. Check the project's Git account on the project page.`;
  return `Refused: ${repository} writes as @${right}, not as @${account.login}.`;
}
