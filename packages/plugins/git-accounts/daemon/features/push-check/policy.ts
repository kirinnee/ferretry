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

/** One ssh command: its options, where, and what runs there. */
interface SshCall {
  readonly options: readonly string[];
  readonly host: string;
  readonly command: string;
}

const PORT = (port: string | undefined): boolean =>
  port !== undefined && /^[0-9]{1,5}$/u.test(port) && Number(port) >= 1 && Number(port) <= 65535;

/** Git adds protocol negotiation and an optional port; no other option is taken. `undefined`: this is no command on a host at all. */
function readSsh(argv: readonly string[]): SshCall | { readonly option: string } | undefined {
  let at = 0;
  const options: string[] = [];
  while (argv[at]?.startsWith('-')) {
    const flag = argv[at++] as string;
    if (flag === '-p') {
      const port = argv[at++];
      if (!PORT(port)) return { option: '-p' };
      options.push('-p', port as string);
    } else if (flag.startsWith('-o')) {
      const option = flag === '-o' ? argv[at++] : flag.slice(2);
      if (
        option === undefined ||
        !/^(?:SendEnv=GIT_PROTOCOL|SetEnv=GIT_PROTOCOL=version=2|BatchMode=yes)$/iu.test(option)
      )
        // Its name alone: a value can be anything.
        return { option: `-o ${/^[A-Za-z]{1,40}/u.exec(option ?? '')?.[0] ?? ''}`.trimEnd() };
      options.push('-o', option);
    } else if (flag === '-4' || flag === '-6') options.push(flag);
    else return { option: /^-[A-Za-z]/u.exec(flag)?.[0] ?? '-' };
  }
  const place = /^(?:[^@\s]+@)?([A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?)\.?$/u.exec(argv[at] ?? '');
  if (place === null || argv.length !== at + 2) return undefined;
  return { options, host: (place[1] as string).toLowerCase(), command: argv[at + 1] as string };
}

/** The connected account's own host, as Ferretry reaches it. It cannot replace any pinned identity/host option. */
export function gitSshInvocation(argv: readonly string[], host: string): GitSshInvocation | undefined {
  const call = readSsh(argv);
  if (call === undefined || 'option' in call) return undefined;
  if (argv.at(-2)?.toLowerCase() !== `git@${host.toLowerCase()}`) return undefined;
  const command = gitRemoteCommand(call.command);
  return command === undefined ? undefined : { command, argv: [...call.options, `git@${host}`, call.command] };
}

/** Git's own commands on any host: there a repository can be any path. */
const GIT_AT_A_HOST =
  /^(?:(?<pack>git-receive-pack|git-upload-pack|git-upload-archive) '(?<path>[^']+)'|(?:git-lfs-authenticate|git-lfs-transfer) (?:'(?<lfs>[^']+)'|(?<bare>[^\s'"`\\]+)) (?<way>upload|download))$/u;

/**
 * Why a command is not one to the account's host. `other` is there for ONE of them alone: Git's own command to a host that is not GitHub, which
 * goes out with the computer's own ssh after a yes. Everything else keeps to GitHub's guards, so its sentence says the way that works.
 */
export function notToTheAccount(
  argv: readonly string[],
  host: string,
): { readonly refused: string; readonly other?: { readonly act: string; readonly argv: readonly string[] } } {
  const only = `Refused: from this ferret, Git over ssh reaches only ${host}, as the connected account.`;
  const elsewhere = `${only} A repository on another host is pushed and pulled outside this project’s ferrets: tell the person.`;
  const call = readSsh(argv);
  if (call === undefined) return { refused: elsewhere };
  if ('option' in call)
    return {
      refused: `Refused: the ssh option ${call.option} is not taken here, Ferretry sets its own. Run the same command without it (look in GIT_SSH_COMMAND and in core.sshCommand).`,
    };
  const own = host.toLowerCase();
  if (call.host === own || call.host.endsWith(`.${own}`))
    return gitRemoteCommand(call.command) === undefined
      ? { refused: elsewhere }
      : {
          refused: `Refused: ${call.host} is reached here as git@${own} alone. Use an address that starts with git@${own}: for the remote.`,
        };
  const git = /\p{Cc}/u.test(call.command) ? undefined : GIT_AT_A_HOST.exec(call.command)?.groups;
  if (git === undefined) return { refused: elsewhere };
  const path = git.path ?? git.lfs ?? git.bare ?? '';
  // A path nobody could read on a card is left out: the host is what the yes is about.
  const what = /^[\w./~+-]{1,80}$/u.test(path) ? `${path} on ${call.host}` : `a repository on ${call.host}`;
  const write = git.pack === 'git-receive-pack' || git.way === 'upload';
  return {
    refused: elsewhere,
    other: {
      act: `${write ? 'to push to' : 'to read'} ${what}`,
      // The ssh settings of the computer can lead a name to any host, GitHub too. What stands on the command line wins over them, so the yes
      // reaches the host it named or none; the key, the port and the user of the settings stay.
      argv: ['-o', `HostName=${call.host}`, ...argv],
    },
  };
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
