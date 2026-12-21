/**
 * A FERRET'S `ssh` (W3-3b): what the shim on its `PATH` runs. The shim asks {@link SshUse.plan} what to do with the arguments and
 * does exactly that, so a ferret can `ssh deploy@box` and it works while the private key stays in the machine's agent.
 *
 * - A destination that is NOT one of an SSH key account's servers is left to plain ssh, untouched and with NO Ferretry identity.
 * - One that is: the account switch is read now (Never, and an archived account, refuse in words; Ask first needs the owner's one
 *   yes, {@link SshGrants}); the server's host key must be pinned by the owner; and only a short list of harmless options may ride along.
 * - Then the real ssh runs with the account's agent as its `IdentityAgent`, the account's PUBLIC key as the one `IdentityFile`
 *   (`IdentitiesOnly=yes`), and `StrictHostKeyChecking=yes` against a `known_hosts` holding exactly that server's pinned keys. The
 *   identity is therefore offered ONLY to the pinned server: a ferret that points a server's name at its own box gets a host-key
 *   failure from ssh, never a signature.
 *
 * GAP (the same as Git accounts' helper): the agent socket is a file of the owner's user, and a ferret runs as that user. It
 * is never named in the ferret's environment, but a ferret that finds the folder could ask the agent to sign for ANY host. Closing
 * it needs the daemon to run ssh itself with the agent answering only that child, or ferrets under another user.
 */
import type { AccountSwitch } from '../../../contract/wire.ts';
import { knownHostsOf, type SshKeyRecord, type SshServerRecord, targetOf } from '../../../contract/routes/index.ts';
import type { SshAgentSupervisor } from '../../../contract/ssh-agents.ts';
import type { SshAccountView } from '../accounts.ts';
import { destinationOf, forbiddenOption, readSshArgv, safeOptionArgs } from './argv.ts';
import { sshAgentKey } from './service.ts';
import type { SshGrants } from './grants.ts';

export type SshPlan =
  /** Not a Ferretry server: run the real ssh with the arguments as typed. */
  | { readonly kind: 'pass'; readonly program: string }
  /** Run `program` with `argv` (the options Ferretry adds, then the ferret's own safe ones). */
  | { readonly kind: 'run'; readonly program: string; readonly argv: readonly string[] }
  | { readonly kind: 'refused'; readonly message: string };

export interface SshUseDeps {
  readonly accounts: { sshAccounts(): Promise<readonly SshAccountView[]> };
  /** What the owner set for an account: an archived account reads Never. Total. */
  readonly switchOf: (id: string) => Promise<AccountSwitch>;
  readonly agents: Pick<SshAgentSupervisor, 'socketFor' | 'publicKeyFile'>;
  /** The private key, opened for the agent loader only (`ssh-add -` on stdin). */
  readonly privateKey: (id: string) => Promise<string | undefined>;
  /** The REAL ssh, by absolute path (never the shim, never a file in the state home). Throws when none is trusted. */
  readonly ssh: () => Promise<string>;
  readonly grants: Pick<SshGrants, 'need'>;
  /** Writes one file beside the sockets (mode 0600) and answers its path. */
  readonly publish: (name: string, text: string) => Promise<string>;
  /** One record per use: the ferret, the account and the server, never a key. Best effort. */
  readonly audit: (use: {
    readonly ferret: string;
    readonly account: string;
    readonly server: string;
  }) => Promise<void>;
}

const UNAVAILABLE =
  'Ferretry could not start the SSH key for this server. Tell the person to open the account and try again.';

export class SshUse {
  constructor(private readonly deps: SshUseDeps) {}

  async plan(ferret: string, argv: readonly string[]): Promise<SshPlan> {
    let program: string;
    try {
      program = await this.deps.ssh();
    } catch {
      return {
        kind: 'refused',
        message: 'ssh cannot run: no trusted ssh program was found on this machine. Install OpenSSH.',
      };
    }
    const read = readSshArgv(argv);
    const where = read === undefined ? undefined : destinationOf(read);
    if (read === undefined || where === undefined || where.user === undefined) return { kind: 'pass', program };
    const matches = (await this.deps.accounts.sshAccounts())
      .toSorted((a, b) => a.id.localeCompare(b.id))
      .flatMap(account =>
        account.ssh.servers
          .filter(
            server =>
              server.host === where.host && server.user === where.user && (server.port ?? 22) === (where.port ?? 22),
          )
          .map(server => ({ account, server })),
      );
    const first = matches[0];
    if (first === undefined) return { kind: 'pass', program };
    const target = targetOf(first.server);
    // The first account the owner has not set to Never serves it; an archived account reads Never.
    let chosen: { account: SshAccountView; server: SshServerRecord; switch: AccountSwitch } | undefined;
    for (const match of matches) {
      const value = match.account.archived ? 'never' : await this.deps.switchOf(match.account.id);
      if (value !== 'never') {
        chosen = { ...match, switch: value };
        break;
      }
    }
    if (chosen === undefined)
      return {
        kind: 'refused',
        message: `Using an SSH key for ${target} is set to Never for ferrets. Ask the owner to change it if you need it.`,
      };
    const { account, server } = chosen;
    if ((server.hostKeys ?? []).length === 0)
      return {
        kind: 'refused',
        message: `The owner has not confirmed ${target}'s host key yet, so Ferretry will not use a key there. Ask the owner to look at the server in Accounts and confirm its fingerprint.`,
      };
    const forbidden = forbiddenOption(read);
    if (forbidden !== undefined)
      return {
        kind: 'refused',
        message: `ssh to ${target} uses a Ferretry key, which does not allow ${forbidden}. Use plain \`ssh ${target} <command>\`.`,
      };
    if (chosen.switch !== 'auto') {
      const verdict = await this.deps.grants.need({ ferret, account: account.id, server: server.id, target });
      if (verdict.kind === 'unavailable') return { kind: 'refused', message: verdict.message };
      if (verdict.kind === 'asked')
        return {
          kind: 'refused',
          message: `I asked the owner whether you may use an SSH key for ${target}. Run the same ssh again after they answer.`,
        };
    }
    const agent = sshAgentKey(account.key);
    let socket: string | undefined;
    let publicKeyFile: string;
    let knownHosts: string;
    try {
      socket = await this.deps.agents.socketFor(agent, () => this.deps.privateKey(account.id));
      publicKeyFile = await this.deps.agents.publicKeyFile(agent, (account.ssh as SshKeyRecord).publicKey);
      knownHosts = await this.deps.publish(`${agent}-${server.id}.known_hosts`, knownHostsOf(server));
    } catch {
      return { kind: 'refused', message: UNAVAILABLE };
    }
    if (socket === undefined) return { kind: 'refused', message: UNAVAILABLE };
    await this.deps.audit({ ferret, account: account.id, server: server.id }).catch(() => undefined);
    return {
      kind: 'run',
      program,
      argv: [
        '-F',
        'none',
        '-o',
        'IdentitiesOnly=yes',
        '-o',
        `IdentityAgent=${socket}`,
        '-o',
        `IdentityFile=${publicKeyFile}`,
        '-o',
        'StrictHostKeyChecking=yes',
        '-o',
        `UserKnownHostsFile=${knownHosts}`,
        '-o',
        'GlobalKnownHostsFile=none',
        '-o',
        'PasswordAuthentication=no',
        '-o',
        'ForwardAgent=no',
        ...(server.port === undefined ? [] : ['-p', String(server.port)]),
        '-l',
        server.user,
        ...safeOptionArgs(read),
        '--',
        server.host,
        ...read.command,
      ],
    };
  }
}
