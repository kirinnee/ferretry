/**
 * Git accounts' project keys live in `ssh-agent`s that ACCOUNTS supervises (W3-3b): one supervisor for the machine, lent through
 * `SshAgentsPort`. This is the borrower's side of it — the one place that names Git accounts' own parts of the loan (its
 * `downloads` folder, its pinned GitHub `known_hosts` text, its `agent_unavailable` refusal) and speaks in (project, account)
 * pairs, so the name of an agent stays Accounts' business.
 *
 * The agent NAMES (`agent-key.ts`) and the BOOT SWEEP (`sweep.ts`) are Git accounts' own, and work with Accounts off: an
 * unclean exit leaves an `ssh-agent` holding a project key behind a stable socket, and the next boot ends it (and removes its
 * files on an unlink) whether or not Accounts can start new agents. Accounts' loan starts and stops the agents; it never
 * reads the process table, so a borrower cannot reach another plugin's agents through it.
 *
 * Accounts off: nothing was started this run, so there is no agent to stop; a start refuses in words (a push then says its
 * key is unavailable rather than silently using none).
 */
import type {
  GeneratedKey,
  RunFolder,
  SshAgentPolicy,
  SshAgentPrograms,
  SshAgentsApi,
  SshAgentSupervisor,
} from '@ferretry/plugin-accounts/contract';
import { agentKey } from '../features/ssh-keys/agent-key.ts';
import { type AgentProcessTable, sweepLeftoverAgents } from '../features/ssh-keys/sweep.ts';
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
  /** The host's process table for the boot sweep, and whose processes are this daemon's. */
  readonly processes: AgentProcessTable;
  readonly uid: number;
  readonly self: number;
}

export class BorrowedAgents implements KeyAgents {
  #made: { readonly api: SshAgentsApi; readonly supervisor: SshAgentSupervisor } | undefined;
  #swept: Promise<unknown> | undefined;

  constructor(private readonly deps: BorrowedAgentsDeps) {}

  /** New work needs the live loan, even after the ONE supervisor has been made. */
  #loan(): { readonly api: SshAgentsApi; readonly supervisor: SshAgentSupervisor } | undefined {
    const api = this.deps.lend();
    if (api === undefined) return undefined;
    if (this.#made !== undefined) return this.#made;
    const { spawn, clock, log, folder, programs, policy } = this.deps;
    this.#made = { api, supervisor: api.supervise({ spawn, clock, log, folder, programs, policy }) };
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
    const { supervisor } = this.#need();
    // An agent an earlier run left behind is ended first (it would run on, unreachable, once its socket is replaced).
    await this.sweepLeftovers();
    return supervisor.socketFor(agentKey(projectId, accountId), privateKey);
  }

  async release(projectId: string, accountId: string): Promise<void> {
    await this.sweepLeftovers();
    const id = agentKey(projectId, accountId);
    // Cleanup keeps the supervisor that owns this run's agents even when Accounts' live port is unavailable.
    const loan = this.#made;
    if (loan !== undefined) {
      await loan.supervisor.release(id);
      return;
    }
    // Accounts off: no agent of this run exists, and the sweep ended any an earlier run left; its files still go.
    await this.deps.folder.remove(`${id}.pub`);
    await this.deps.folder.remove(`${id}.sock`);
  }

  async publicKeyFile(projectId: string, accountId: string, publicKey: string): Promise<string> {
    return this.#need().supervisor.publicKeyFile(agentKey(projectId, accountId), publicKey);
  }

  async knownHostsFile(): Promise<string> {
    return this.#need().supervisor.knownHostsFile();
  }

  /** Ends this daemon's own agents an earlier unclean run left behind in the folder. Once; never throws; with or without Accounts. */
  sweepLeftovers(): Promise<unknown> {
    const { processes, uid, self, folder, clock, log } = this.deps;
    this.#swept ??= sweepLeftoverAgents({
      leftovers: { table: processes, uid, self },
      folder: folder.path,
      remove: name => folder.remove(name),
      clock,
      log,
    });
    return this.#swept;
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
