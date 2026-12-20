/**
 * One `ssh-agent` per key (Git accounts' project keys today, an SSH key account's next), so a ferret that may use that key can USE it through a socket and can never
 * read it. Accounts owns this one supervisor; a plugin with keys of its own takes it through `SshAgentsPort` and names its folder,
 * its pinned `known_hosts` text and its refusal (`SshAgentPolicy`). The supervisor owns three facts:
 *
 * - The sockets, the pinned `known_hosts` and the public key files live in ONE private folder at a STABLE path: the
 *   owning plugin's own kernel-made `downloads` folder, the same on every run. A ferret that was started before a daemon
 *   restart or update still has `SSH_AUTH_SOCK` and `UserKnownHostsFile` in its environment, and those paths must
 *   still mean the same thing afterwards (a fresh temp folder per run left them pointing at nothing, and a push failed
 *   with "Host key verification failed"). The path is bounded to fit a unix socket; the agent makes each socket 0600.
 * - The private key reaches the agent on `ssh-add -`'s STDIN and nowhere else: not an argument, not an environment
 *   variable, not a file. And it reaches only the REAL `ssh-add`: both programs run by the absolute path the locator
 *   found outside the state home, and with none found nothing starts.
 * - Agents start lazily, on the first ask for an account's socket (and at boot for the accounts that have a key, so a
 *   ferret that outlived a restart finds its socket again), and stop when the account is removed or the daemon stops.
 * - A socket name is the key's (`agent-key.ts`), never reused for another. A stale file left by an agent that died unclean is
 *   removed before the new one binds; an agent that is still stopping is waited for first, because it removes its own
 *   socket path when it exits and would otherwise remove the new agent's.
 *
 * - An agent is a child of the daemon, so a clean stop kills every one. After an UNCLEAN daemon death (SIGKILL) nobody
 *   stopped them: the next boot finds this daemon's own leftovers (an `ssh-agent -D -a <this folder>/pk-<digest>.sock` of its
 *   own uid, `sweep.ts`) and ends them BEFORE the first new agent starts. A power loss takes them with the machine.
 */
import type { ChildHandle, Clock, Log, SpawnPort } from '@ferretry/kernel/contract';
import { ApiError } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type {
  AgentKey,
  LeftoverAgents,
  RunFolder,
  SshAgentPolicy,
  SshAgentPrograms,
  SshAgentSupervisor,
} from '../../../contract/ssh-agents.ts';
import { sweepLeftoverAgents } from './sweep.ts';

/** The whole wait for an agent to listen: it holds the account's queue, so it is bounded in wall-clock time. */
const READY_DEADLINE_MS = 5_000;
const READY_WAIT_MS = 50;
const READY_PROBE_MS = 1_000;
const KNOWN_HOSTS_NAME = 'known_hosts';
/** A unix socket path is limited (104 bytes on macOS, 108 on Linux): a longer one is refused up front, in words. */
const MAX_SOCKET_PATH = 100;
/** The longest an agent that is stopping is waited for before its replacement starts. */
const STOP_WAIT_MS = 3_000;

/** What an owner that says nothing else gets: no pinned hosts and a plain refusal. */
const DEFAULT_POLICY: SshAgentPolicy = {
  label: 'accounts',
  knownHosts: () => '',
  unavailable: () => new ApiError(503, 'the ssh-agent for this account could not be started', 'agent_unavailable'),
};

interface Running {
  readonly socket: string;
  readonly child: ChildHandle;
}

export class AgentSupervisor implements SshAgentSupervisor {
  readonly #running = new Map<AgentKey, Running>();
  /** An agent that was told to stop: its exit, so a replacement waits for it to have removed its socket. */
  readonly #stopping = new Map<AgentKey, Promise<unknown>>();
  readonly #starting = new Map<AgentKey, Promise<string | undefined>>();
  #knownHosts: Promise<string> | undefined;
  #swept: Promise<unknown> | undefined;
  #stopped = false;

  constructor(
    private readonly spawn: Pick<SpawnPort, 'run' | 'start'>,
    private readonly folder: RunFolder,
    private readonly clock: Pick<Clock, 'sleep' | 'after'>,
    private readonly log: Pick<Log, 'warn'>,
    /**
     * The ABSOLUTE path of `ssh-agent` / `ssh-add` (`../../lib/program-locator.ts`: never a file in the state home, never a
     * bare name): `ssh-add -` gets the account's PRIVATE KEY on stdin. It throws when there is no trusted one, and then
     * nothing starts and no key is read.
     */
    private readonly programs: SshAgentPrograms,
    /** The host's process table, to end agents an earlier unclean death left behind. Absent: nothing is swept. */
    private readonly leftovers?: LeftoverAgents,
    /** What differs per owner: its log label, its pinned `known_hosts` text and its refusal. */
    private readonly policy: SshAgentPolicy = DEFAULT_POLICY,
  ) {}

  /**
   * Ends this daemon's own agents that an earlier run left behind (`sweep.ts`). Runs once, and every start waits for it,
   * so it can never end an agent THIS run started. Never throws.
   */
  sweepLeftovers(): Promise<unknown> {
    this.#swept ??=
      this.leftovers === undefined
        ? Promise.resolve()
        : sweepLeftoverAgents({
            leftovers: this.leftovers,
            folder: this.folder.path,
            remove: name => this.folder.remove(name),
            clock: this.clock,
            log: this.log,
            label: this.policy.label,
          });
    return this.#swept;
  }

  /** The socket of the account's agent, starting it and loading `privateKey` into it when it is not running. */
  socketFor(id: AgentKey, privateKey: () => Promise<string | undefined>): Promise<string | undefined> {
    const live = this.#running.get(id);
    if (live !== undefined) return Promise.resolve(live.socket);
    const pending = this.#starting.get(id);
    if (pending !== undefined) return pending;
    const started = (async () => {
      const key = await privateKey();
      if (key === undefined) return undefined;
      return await this.#start(id, key);
    })().finally(() => this.#starting.delete(id));
    this.#starting.set(id, started);
    return started;
  }

  /** Stops one account's agent (its key leaves memory with it). */
  stop(id: AgentKey): void {
    const live = this.#running.get(id);
    this.#running.delete(id);
    if (live === undefined) return;
    const gone = live.child.exited.then(
      () => undefined,
      () => undefined,
    );
    this.#stopping.set(id, gone);
    void gone.then(() => {
      if (this.#stopping.get(id) === gone) this.#stopping.delete(id);
    });
    live.child.kill('SIGTERM');
  }

  /** The key is gone for good: its agent ends and its public key file goes (a stale `.sock` is removed by the next start or the boot sweep). */
  async release(id: AgentKey): Promise<void> {
    const live = this.#running.get(id);
    this.stop(id);
    if (live !== undefined) {
      const gone = live.child.exited.then(
        () => true,
        () => true,
      );
      const stopped = await Promise.race([gone, this.clock.sleep(milliseconds(STOP_WAIT_MS)).then(() => false)]);
      if (!stopped) {
        live.child.kill('SIGKILL');
        if (!(await Promise.race([gone, this.clock.sleep(milliseconds(STOP_WAIT_MS)).then(() => false)])))
          throw this.#unavailable();
      }
    } else {
      const leaving = this.#stopping.get(id);
      if (
        leaving !== undefined &&
        !(await Promise.race([
          leaving.then(() => true),
          this.clock.sleep(milliseconds(STOP_WAIT_MS)).then(() => false),
        ]))
      )
        throw this.#unavailable();
    }
    await this.folder.remove(`${id}.pub`);
  }

  /** The daemon is stopping: every agent ends. The folder stays: a running ferret's paths must mean the same next run. */
  async stopAll(): Promise<void> {
    this.#stopped = true;
    for (const id of [...this.#running.keys()]) this.stop(id);
    this.#knownHosts = undefined;
    await Promise.race([
      Promise.allSettled([...this.#stopping.values()]),
      this.clock.sleep(milliseconds(STOP_WAIT_MS)).catch(() => undefined),
    ]);
  }

  /** The path an account's agent listens on: the same on every run. */
  socketPath(id: AgentKey): string {
    return `${this.folder.path}/${id}.sock`;
  }

  /** A file holding the account's PUBLIC key (ssh's `IdentityFile` and git's `user.signingkey`); a public key is not a secret. */
  async publicKeyFile(id: AgentKey, publicKey: string): Promise<string> {
    await this.#ready();
    await this.folder.publish(`${id}.pub`, `${publicKey.trim()}\n`, 0o644);
    return `${this.folder.path}/${id}.pub`;
  }

  /** A `known_hosts` file pinning every forge's published keys, kept beside the sockets (read-only to everyone but this user). */
  knownHostsFile(): Promise<string> {
    this.#knownHosts ??= (async () => {
      await this.#ready();
      await this.folder.publish(KNOWN_HOSTS_NAME, this.policy.knownHosts(), 0o600);
      return `${this.folder.path}/${KNOWN_HOSTS_NAME}`;
    })();
    const known = this.#knownHosts;
    // A failure must not stick: the next ask tries again.
    known.catch(() => {
      if (this.#knownHosts === known) this.#knownHosts = undefined;
    });
    return known;
  }

  async #start(id: AgentKey, privateKey: string): Promise<string> {
    await this.#ready();
    // The ACTUAL path this account's agent will bind, in bytes (a socket path is bytes, not characters).
    if (Buffer.byteLength(this.socketPath(id)) > MAX_SOCKET_PATH) {
      this.log.warn(`${this.policy.label}: the agent folder path is too long for this socket`, { account: id });
      throw this.#unavailable();
    }
    // Which programs run is settled BEFORE anything starts: an `ssh-add` that cannot be trusted never sees the key.
    let agentProgram: string;
    let addProgram: string;
    try {
      agentProgram = await this.programs('ssh-agent');
      addProgram = await this.programs('ssh-add');
    } catch (error) {
      this.log.warn(`${this.policy.label}: no trusted ssh-agent / ssh-add was found, so no account agent was started`, {
        account: id,
        reason: error instanceof Error ? error.message : 'unknown',
      });
      throw this.#unavailable();
    }
    // An agent an earlier run left behind is ended first (it would run on, unreachable, once its socket is replaced).
    await this.sweepLeftovers();
    // The last agent of this account is gone before the next binds: it removes its socket path as it exits.
    const leaving = this.#stopping.get(id);
    if (leaving !== undefined)
      await Promise.race([leaving, this.clock.sleep(milliseconds(STOP_WAIT_MS)).catch(() => undefined)]);
    const socket = this.socketPath(id);
    // A file left by an agent that died unclean: `-a` refuses an existing path.
    await this.folder.remove(`${id}.sock`);
    if (this.#stopped) throw this.#unavailable();
    // `-D`: stay in the foreground, so the daemon owns the process; `-a`: this socket and no other.
    const child = this.spawn.start(agentProgram, ['-D', '-a', socket], { sealed: true, ownGroup: true });
    // Nothing the agent says is worth keeping, but it must be READ: a closed read end kills the agent with SIGPIPE when it
    // prints `SSH_AUTH_SOCK`, and a stream nobody reads can stall it.
    void child.stdout.pipeTo(new WritableStream()).catch(() => undefined);
    void child.stderr.pipeTo(new WritableStream()).catch(() => undefined);
    // An agent that ends, or whose exit cannot be read, is no longer running (a rejection must never go unhandled).
    const forget = (): void => {
      if (this.#running.get(id)?.child === child) this.#running.delete(id);
    };
    void child.exited.then(forget, forget);
    try {
      await this.#untilReady(socket, addProgram);
      // A daemon that stopped while this agent was coming up must not hand it the key.
      if (this.#stopped) throw this.#unavailable();
      // The key goes in on stdin. `SSH_AUTH_SOCK` is a path, not a secret; nothing else rides along (`sealed`).
      const added = await this.spawn.run(addProgram, ['-'], {
        sealed: true,
        env: { SSH_AUTH_SOCK: socket },
        stdin: privateKey,
        timeout: milliseconds(10_000),
      });
      if (added.exitCode !== 0 || this.#stopped) throw this.#unavailable();
    } catch (error) {
      child.kill('SIGTERM');
      this.log.warn(`${this.policy.label}: an account agent could not be started`, { account: id });
      throw error instanceof ApiError ? error : this.#unavailable();
    }
    this.#running.set(id, { socket, child });
    return socket;
  }

  /**
   * `ssh-add -l` answers 0 (keys) or 1 (none) once the agent listens, and 2 while it cannot be reached. The WHOLE wait,
   * probes included, ends at {@link READY_DEADLINE_MS}: this runs inside the account's start, which others queue behind.
   */
  async #untilReady(socket: string, addProgram: string): Promise<void> {
    const over = new AbortController();
    const cancel = this.clock.after(milliseconds(READY_DEADLINE_MS), () => over.abort());
    const late = new Promise<undefined>(resolve => over.signal.addEventListener('abort', () => resolve(undefined)));
    try {
      while (!over.signal.aborted) {
        const probe = await Promise.race([
          this.spawn
            .run(addProgram, ['-l'], {
              sealed: true,
              env: { SSH_AUTH_SOCK: socket },
              timeout: milliseconds(READY_PROBE_MS),
            })
            .catch(() => undefined),
          late,
        ]);
        if (probe !== undefined && (probe.exitCode === 0 || probe.exitCode === 1)) return;
        await this.clock.sleep(milliseconds(READY_WAIT_MS), over.signal).catch(() => undefined);
      }
      throw this.#unavailable();
    } finally {
      cancel();
    }
  }

  #unavailable(): ApiError {
    return this.policy.unavailable();
  }

  /** The folder is private; otherwise nothing is written to it. (A socket's own length is checked where its path is known.) */
  async #ready(): Promise<void> {
    if (this.#stopped) throw this.#unavailable();
    if (!(await this.folder.isPrivate())) {
      this.log.warn(`${this.policy.label}: the agent folder is not private`);
      throw this.#unavailable();
    }
  }
}
