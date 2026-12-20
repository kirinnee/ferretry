/**
 * Git accounts' project keys live in `ssh-agent`s that ACCOUNTS supervises (W3-3b): one supervisor for the machine, lent through
 * `SshAgentsPort`. This is the borrower's side of it — the one place that names Git accounts' own parts of the loan (its
 * `downloads` folder, its pinned GitHub `known_hosts` text, its `agent_unavailable` refusal) and speaks in (project, account)
 * pairs, so the name of an agent stays Accounts' business.
 *
 * Accounts off: nothing was ever started, so there is nothing to release and nothing to sweep, and a start refuses in words
 * (a push then says its key is unavailable rather than silently using none).
 */
import type {
  GeneratedKey,
  RunFolder,
  SshAgentPolicy,
  SshAgentPrograms,
  SshAgentsApi,
  SshAgentSupervisor,
  AgentProcessTable,
} from '@ferretry/plugin-accounts/contract';
import { ApiError, type Clock, type Log, type SpawnPort } from '@ferretry/kernel/contract';
import { GIT_ACCOUNT_CODES, GIT_PROVIDERS } from '../../contract/index.ts';
import { forgeFor } from '../forges/index.ts';

/** What the project key service needs of the agents: pairs in, sockets and public files out, never a private key out. */
export interface KeyAgents {
  /** The socket of the pair's agent, starting it and loading the key (asked for only now) when it is not running. */
  socketFor(
    projectId: string,
    accountId: string,
    privateKey: () => Promise<string | undefined>,
  ): Promise<string | undefined>;
  /** The pair's key is gone for good: its agent ends and its public file goes. */
  release(projectId: string, accountId: string): Promise<void>;
  /** A file holding the pair's PUBLIC key (ssh's `IdentityFile`, git's `user.signingkey`). */
  publicKeyFile(projectId: string, accountId: string, publicKey: string): Promise<string>;
  /** A `known_hosts` file pinning every forge's published keys. */
  knownHostsFile(): Promise<string>;
  /** Ends this daemon's own agents an earlier unclean run left behind. */
  sweepLeftovers(): Promise<unknown>;
  /** The daemon is stopping: every agent ends. */
  stopAll(): Promise<void>;
  /** A fresh ed25519 key (its private half is the caller's to seal). */
  generateKey(comment: string): GeneratedKey;
}

export interface BorrowedAgentsDeps {
  /** Accounts' loan, looked up on every call (`uses.sshAgents.current()`); `undefined` when Accounts is off. */
  readonly lend: () => SshAgentsApi | undefined;
  readonly spawn: Pick<SpawnPort, 'run' | 'start'>;
  readonly clock: Pick<Clock, 'sleep' | 'after'>;
  readonly log: Pick<Log, 'warn'>;
  readonly folder: RunFolder;
  readonly programs: SshAgentPrograms;
  readonly policy: SshAgentPolicy;
  readonly processes?: AgentProcessTable;
}

export class BorrowedAgents implements KeyAgents {
  #made: { readonly api: SshAgentsApi; readonly supervisor: SshAgentSupervisor } | undefined;

  constructor(private readonly deps: BorrowedAgentsDeps) {}

  /** The loan and the ONE supervisor made from it (the first ask makes it; a second would sweep the first's agents). */
  #loan(): { readonly api: SshAgentsApi; readonly supervisor: SshAgentSupervisor } | undefined {
    if (this.#made !== undefined) return this.#made;
    const api = this.deps.lend();
    if (api === undefined) return undefined;
    const { lend: _lend, processes, ...rest } = this.deps;
    this.#made = { api, supervisor: api.supervise({ ...rest, ...(processes === undefined ? {} : { processes }) }) };
    return this.#made;
  }

  #need(): { readonly api: SshAgentsApi; readonly supervisor: SshAgentSupervisor } {
    const loan = this.#loan();
    if (loan === undefined) throw this.deps.policy.unavailable();
    return loan;
  }

  async socketFor(
    projectId: string,
    accountId: string,
    privateKey: () => Promise<string | undefined>,
  ): Promise<string | undefined> {
    const { api, supervisor } = this.#need();
    return supervisor.socketFor(api.agentKey(projectId, accountId), privateKey);
  }

  async release(projectId: string, accountId: string): Promise<void> {
    const loan = this.#loan();
    if (loan !== undefined) await loan.supervisor.release(loan.api.agentKey(projectId, accountId));
  }

  async publicKeyFile(projectId: string, accountId: string, publicKey: string): Promise<string> {
    const { api, supervisor } = this.#need();
    return supervisor.publicKeyFile(api.agentKey(projectId, accountId), publicKey);
  }

  async knownHostsFile(): Promise<string> {
    return this.#need().supervisor.knownHostsFile();
  }

  async sweepLeftovers(): Promise<unknown> {
    return await this.#loan()?.supervisor.sweepLeftovers();
  }

  async stopAll(): Promise<void> {
    await this.#made?.supervisor.stopAll();
  }

  generateKey(comment: string): GeneratedKey {
    return this.#need().api.generateKey(comment);
  }
}

/** What Git accounts says to the shared supervisor: its log label, GitHub's pinned host keys, its own refusal and code. */
export const gitAgentPolicy: SshAgentPolicy = {
  label: 'git-accounts',
  knownHosts: () => GIT_PROVIDERS.map(provider => forgeFor(provider).knownHosts()).join(''),
  unavailable: () =>
    new ApiError(503, 'the ssh-agent for this Git account could not be started', GIT_ACCOUNT_CODES.agentUnavailable),
};
