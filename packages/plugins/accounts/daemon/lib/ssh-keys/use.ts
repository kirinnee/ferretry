/** A ferret receives only its live grant’s destination-constrained agent and owner-pinned SSH arguments. */
import type { AccountSwitch } from '../../../contract/wire.ts';
import { type SshServerRecord, targetOf } from '../../../contract/routes/index.ts';
import type { GrantAgents, GrantAgentKit } from './grant-agents.ts';
import type { SshAccountView } from '../accounts.ts';
import { destinationOf, forbiddenOption, readSshArgv, safeOptionArgs } from './argv.ts';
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
  readonly agents: Pick<GrantAgents, 'forGrant'>;
  /** The private key, opened only after the loader authenticates its connected agent peer. */
  readonly privateKey: (id: string) => Promise<string | undefined>;
  /** The REAL ssh, by absolute path (never the shim, never a file in the state home). Throws when none is trusted. */
  readonly ssh: () => Promise<string>;
  readonly grants: Pick<SshGrants, 'need' | 'lease'>;
  /** Plan issuance only: the ferret, account and server; never an SSH success claim or a key. Best effort. */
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
    {
      const verdict = await this.deps.grants.need({ ferret, account: account.id, server: server.id, target });
      if (verdict.kind === 'unavailable') return { kind: 'refused', message: verdict.message };
      if (verdict.kind === 'asked')
        return {
          kind: 'refused',
          message: `I asked the owner whether you may use an SSH key for ${target}. Run the same ssh again after they answer.`,
        };
    }
    const lease = this.deps.grants.lease({ ferret, account: account.id, server: server.id, target });
    if (lease === undefined) return { kind: 'refused', message: UNAVAILABLE };
    let kit: GrantAgentKit;
    try {
      kit = await this.deps.agents.forGrant(lease, server, account.ssh.publicKey, () =>
        this.deps.privateKey(account.id),
      );
    } catch (error) {
      return {
        kind: 'refused',
        message: error instanceof Error && error.message.includes('OpenSSH 8.9') ? error.message : UNAVAILABLE,
      };
    }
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
        `IdentityAgent=${kit.socket}`,
        '-o',
        `IdentityFile=${kit.publicKeyFile}`,
        '-o',
        'StrictHostKeyChecking=yes',
        '-o',
        `UserKnownHostsFile=${kit.knownHosts}`,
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
