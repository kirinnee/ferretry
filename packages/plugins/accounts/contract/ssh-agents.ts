/**
 * THE MACHINE'S SSH AGENTS (W3-3b): one supervisor, owned by Accounts, that keeps one `ssh-agent` per key so a ferret can
 * USE a key through a socket and can never read it. A plugin that has keys of its own (Git accounts' project keys) takes the
 * supervisor through this port and names its own folder, its own pinned `known_hosts` text and its own refusal; it does not
 * run a second supervisor of its own.
 *
 * What is lent is the code, not a process: the borrower's own spawn, clock and log run it, so its agents are ITS children.
 * The loan is BUILT FOR ONE BORROWER (`perNeeder`: the kernel names it, a plugin cannot claim to be another) and holds no
 * view of the machine: no process table, no listing, no signal beyond the agents that borrower's own supervisor started. The
 * boot sweep of leftovers after an unclean exit is the borrower's own (it must work with Accounts off), so nothing here
 * reads or signals a process it did not start. A folder belongs to the first borrower that supervises it.
 *
 * Why a port and not a hook: a `provide` hook names the plugin that PROVIDES a value (`takers`), and here the provider is
 * Accounts and the user is the other plugin. Nothing here ever answers a private key: the key goes in on `ssh-add -`'s
 * stdin and nowhere else.
 */
import { type ApiError, type Clock, definePort, type Log, type SpawnPort } from '@ferretry/kernel/contract';

/** What names one key's agent: its socket (`<key>.sock`) and public key file (`<key>.pub`). The borrower chooses it (Git accounts: `pk-` and 16 hex characters). */
export type AgentKey = string;

/** The private folder the agents live in: stable across runs, made by the kernel, never listed to a ferret. */
export interface RunFolder {
  /** The absolute path; the same on every run. */
  readonly path: string;
  /** Whether every folder down to it is a plain folder only this user can change. */
  isPrivate(): Promise<boolean>;
  /** Removes one name (a stale socket); nothing when it is not there. */
  remove(name: string): Promise<void>;
  /** Writes one file with exactly `mode`, replacing what was there atomically. */
  publish(name: string, text: string, mode: number): Promise<void>;
  /** Makes the folder `name` (when it is not there), removes everything in it, and leaves it with exactly `mode`. */
  emptyDirectory(name: string, mode: number): Promise<void>;
}

/** What differs between the plugins that keep agents: how they word their log lines, what they pin, what they refuse with. */
export interface SshAgentPolicy {
  /** The prefix of this plugin's log lines (`git-accounts`), so a line says whose agent it is. */
  readonly label: string;
  /** The text of the `known_hosts` file the agents' ssh pins: the host keys this plugin's servers publish. */
  knownHosts(): string;
  /** The refusal when an agent cannot be started (a 503 with the plugin's own code). */
  unavailable(): ApiError;
}

/** The supervisor of one folder's agents. */
export interface SshAgentSupervisor {
  /** The socket of the key's agent, starting it and loading the key (read only now, on stdin) when it is not running. */
  socketFor(id: AgentKey, privateKey: () => Promise<string | undefined>): Promise<string | undefined>;
  /** Stops one agent (its key leaves memory with it). */
  stop(id: AgentKey): void;
  /** The key is gone for good: its agent ends and its public key file goes. */
  release(id: AgentKey): Promise<void>;
  /** The daemon is stopping: every agent ends. The folder stays. */
  stopAll(): Promise<void>;
  /** The path a key's agent listens on: the same on every run. */
  socketPath(id: AgentKey): string;
  /** A file holding the PUBLIC key (ssh's `IdentityFile` and git's `user.signingkey`). */
  publicKeyFile(id: AgentKey, publicKey: string): Promise<string>;
  /** A `known_hosts` file beside the sockets, holding the policy's pinned host keys. */
  knownHostsFile(): Promise<string>;
}

/** A fresh ed25519 key pair. The private text is SECRET: its one caller seals it and feeds it to `ssh-add -` on stdin. */
export interface GeneratedKey {
  readonly privateKey: string;
  /** `ssh-ed25519 AAAA… <comment>`. */
  readonly publicKey: string;
  /** `SHA256:` + the unpadded base64 of the SHA-256 of the key blob, as `ssh-keygen -l` prints it. */
  readonly fingerprint: string;
}

/** The programs the supervisor runs with a key: the REAL ones, by absolute path (a refusal when none is trusted). */
export type SshAgentPrograms = (name: 'ssh-agent' | 'ssh-add') => Promise<string>;

export interface SuperviseOptions {
  /** The borrower's own kernel ports: its agents are its children, started and timed by it. */
  readonly spawn: Pick<SpawnPort, 'run' | 'start'>;
  readonly clock: Pick<Clock, 'sleep' | 'after'>;
  readonly log: Pick<Log, 'warn'>;
  readonly folder: RunFolder;
  readonly programs: SshAgentPrograms;
  readonly policy: SshAgentPolicy;
}

export interface SshAgentsApi {
  /** A supervisor over `folder`, which must not be another borrower's (refused with a sentence): it runs and signals only the agents it started. */
  supervise(options: SuperviseOptions): SshAgentSupervisor;
  /** A fresh ed25519 key; `comment` names it in `ssh-add -l` (a plain label, never a secret). */
  generateKey(comment: string): GeneratedKey;
}

export const SshAgentsPort = definePort<SshAgentsApi>('ssh-agents');
