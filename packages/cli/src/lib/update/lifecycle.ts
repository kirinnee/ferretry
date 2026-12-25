/** The restart/install slice of today's daemon controller, using its copied supervisors and ownership checks. */
import type { DaemonLayout } from '../daemon/layout.ts';
import { nixStorePathOf } from '../daemon/nix-store.ts';
import type {
  DaemonStartHandle,
  IDaemonLifecycleClaim,
  IDaemonLifecycleLockPort,
  IDaemonSupervisor,
  IServiceDefinitionSupervisor,
  INixGcRootPort,
  LocalUpdateHealth,
} from '../daemon/ports.ts';
import { launchdThrottled, servesOutsideSupervisor } from '../daemon/probe.ts';
import {
  bindRefusedSentence,
  decideRestartBind,
  incumbentBindOf,
  movedPortLine,
  type RecordedBind,
  type RestartBind,
  type RestartFacts,
  restartBindOf,
  wayBackBind,
} from '../daemon/restart-bind.ts';
import { decideShutdown, defaultShutdownPolicy } from '../daemon/readiness.ts';
import { UnsupportedServiceManagerError } from '../daemon/supervisor.ts';
import type { IClockPort, IDaemonOutput, InstalledDaemonBinary } from './machine.ts';
import type { IUpdateLifecyclePort } from './ports.ts';

export interface UpdateLifecycleDeps {
  readonly layout: DaemonLayout;
  readonly service: IServiceDefinitionSupervisor | undefined;
  readonly direct: IDaemonSupervisor;
  readonly locks: IDaemonLifecycleLockPort;
  readonly nix: INixGcRootPort;
  readonly clock: IClockPort;
  readonly out: IDaemonOutput;
  installed(): InstalledDaemonBinary;
  versionOf(path: string): string | undefined;
  executable(path: string): boolean;
  health(): Promise<LocalUpdateHealth | undefined>;
  verifyIsolated(path: string, version: string, timeoutMs: number): Promise<void>;
  /** Where a direct daemon binds, read before it is stopped (the same read `fy daemon restart` makes). Absent: today's start. */
  readonly restartFacts?: () => Promise<RestartFacts>;
  /** The health of whatever answers at exactly `host`:`port`, never through the general lookup (it falls back to another daemon's address). */
  readonly healthAt?: (host: string, port: number) => Promise<LocalUpdateHealth | undefined>;
  /** Why nothing could listen on `port` of `host` right now, in plain words, or `undefined` when it could. Absent: not asked. */
  readonly portProblem?: (host: string, port: number) => Promise<string | undefined>;
}

export class UpdateLifecycle implements IUpdateLifecyclePort {
  constructor(private readonly deps: UpdateLifecycleDeps) {}
  installed(): InstalledDaemonBinary {
    return this.deps.installed();
  }
  versionOf(path: string): string | undefined {
    return this.deps.versionOf(path);
  }
  executable(path: string): boolean {
    return this.deps.executable(path);
  }
  /**
   * Which build serves. Given the process a start launched, an answer counts only when it IS that process (its pid, and
   * its start identity where the handle has one), so another daemon at the same address is never taken for it. A launcher
   * that starts `fyd` as a child gives another pid: the daemon is then the one this home's run record names while the
   * launched process still lives. `at` asks at exactly that saved address, for an old build that writes no run record.
   */
  async probe(launched?: DaemonStartHandle, at?: RecordedBind): Promise<LocalUpdateHealth | undefined> {
    const health =
      at === undefined || this.deps.healthAt === undefined
        ? await this.deps.health()
        : await this.deps.healthAt(at.host, at.port);
    if (health === undefined || launched?.pid === undefined) return health;
    if (health.pid === launched.pid)
      return launched.identity === undefined || (await this.deps.direct.identify(health.pid)) === launched.identity
        ? health
        : undefined;
    if (this.deps.restartFacts === undefined) return undefined;
    const named = (await this.deps.restartFacts()).recorded?.pid === health.pid;
    return named && (await this.deps.direct.inspect(launched)).state === 'running' ? health : undefined;
  }

  /** The line to say once the restarted daemon runs on another port than `was`: said after it really moved, never before. */
  async movedFrom(was: RecordedBind | undefined): Promise<string | undefined> {
    if (was === undefined || this.deps.restartFacts === undefined) return undefined;
    const facts = await this.deps.restartFacts();
    const now = facts.recorded;
    if (now === undefined || now.port === was.port) return undefined;
    const bind = decideRestartBind({ ...facts, recorded: was });
    const name = this.deps.layout.daemonName;
    return bind.port?.value === now.port
      ? movedPortLine(name, bind)
      : `${name} port ${String(was.port)} -> ${String(now.port)}`;
  }
  async verifyIsolated(path: string, version: string, timeoutMs: number): Promise<void> {
    await this.deps.verifyIsolated(path, version, timeoutMs);
  }

  async staleDefinition(): Promise<string | undefined> {
    const service = this.deps.service;
    if (service === undefined || !(await service.installed())) return undefined;
    return launchdThrottled(await service.inspect()) ? 'launchd ProcessType is not Interactive' : undefined;
  }

  async restart(
    options: {
      readonly returnTo?: RecordedBind;
      readonly onIncumbent?: (bind: RecordedBind | undefined) => void;
      /** Runs once the old daemon is stopped and proved gone, before the new one starts. A throw there starts nothing. */
      readonly afterStop?: () => Promise<void>;
    } = {},
  ): Promise<DaemonStartHandle | undefined> {
    // Resolve before stopping: an absent executable must never cost the incumbent its uptime.
    const daemon = this.installed();
    let launched: DaemonStartHandle | undefined;
    await this.#serialized('restart', async () => {
      const service = this.deps.service;
      const owner = service !== undefined && (await service.installed()) ? service : this.deps.direct;
      const health = await this.deps.health();
      await owner.assertServes(health?.pid);
      await this.#pin(daemon.path);
      if (owner === service && service?.restartInPlace !== undefined) {
        if (options.afterStop === undefined) {
          if (servesOutsideSupervisor(await service.inspect(), health)) await this.#stop(this.deps.direct, health);
          await service.restartInPlace(daemon.path);
        } else {
          // Looking at the data needs a moment with nothing running, so the stop is its own step here; the unit is
          // started again by the same command a plain restart uses.
          await this.#bringDown(owner, health);
          await options.afterStop();
          await service.restartInPlace(daemon.path);
        }
      } else {
        // The update restarts a direct daemon on the port it had, exactly as `fy daemon restart` does; its way BACK
        // (`returnTo`) goes to the address read before the first stop, because by then nothing answers any more.
        // The address of the very process about to be stopped, read INSIDE the claim and handed out before anything is
        // stopped, so it reaches the way back even when the start after it fails.
        // A manager's daemon has none: the manager decides where it returns, so its way back is asked where it really serves.
        if (owner === this.deps.direct && this.deps.restartFacts !== undefined)
          options.onIncumbent?.(incumbentBindOf(await this.deps.restartFacts(), health?.pid));
        const bind = await this.#bindOf(owner, health, options.returnTo);
        if (bind?.refusal !== undefined) throw new Error(bind.refusal);
        if (bind?.movesFrom !== undefined && bind.port !== undefined && this.deps.portProblem !== undefined) {
          const problem = await this.deps.portProblem(bind.host, bind.port.value);
          if (problem !== undefined) throw new Error(bindRefusedSentence(this.deps.layout.daemonName, bind, problem));
        }
        if (!(await this.#bringDown(owner, health)))
          this.deps.out.warn(`${this.deps.layout.daemonName} was not running; starting it`);
        await options.afterStop?.();
        launched = await owner.start(
          daemon.path,
          bind === undefined ? undefined : { environment: bind.environment, argv: bind.argv },
        );
      }
    });
    return launched;
  }

  async #bindOf(
    owner: IDaemonSupervisor,
    health: LocalUpdateHealth | undefined,
    returnTo: RecordedBind | undefined,
  ): Promise<RestartBind | undefined> {
    if (owner !== this.deps.direct || this.deps.restartFacts === undefined) return undefined;
    if (returnTo === undefined) return restartBindOf(await this.deps.restartFacts(), health?.pid);
    // A replacement that serves on B while A is the way back: A is tried BEFORE B is stopped, as for any move.
    const back = wayBackBind(returnTo);
    const live = incumbentBindOf(await this.deps.restartFacts(), health?.pid);
    return live === undefined || live.port === returnTo.port ? back : { ...back, movesFrom: live.port };
  }

  async installAt(path: string, options: { readonly afterStop?: () => Promise<void> } = {}): Promise<void> {
    if (!this.executable(path)) throw new Error(`${path} is not an executable file`);
    await this.#serialized('install', async () => {
      const service = this.deps.service;
      if (service === undefined) throw new UnsupportedServiceManagerError();
      const health = await this.deps.health();
      await service.assertServes(health?.pid);
      if (options.afterStop !== undefined) {
        await this.#bringDown(service, health);
        await options.afterStop();
      } else if (servesOutsideSupervisor(await service.inspect(), health)) await this.#stop(this.deps.direct, health);
      await this.#pin(path);
      await service.install(path);
    });
  }

  /**
   * Ends whatever serves this home and proves its process gone, starting nothing, or says why it could not prove it.
   *
   * A SERVICE THAT IS LOADED IS ALWAYS ASKED TO STOP, whatever state it reports: a build that crashes at once is between two
   * starts most of the time, and launchd then says `failed` or `stopped` while it is about to start it again. Only a job that is
   * not loaded counts as stopped. A DIRECT daemon is stopped by every pid known for it (the one that answered, the one its run
   * record names, the one a start launched); with none known and a start made, nothing is proved, and that is said. Only when
   * nothing was ever started is there nothing to stop.
   */
  async stopNew(
    launched?: DaemonStartHandle,
  ): Promise<{ readonly stopped: true } | { readonly stopped: false; readonly why: string }> {
    try {
      await this.#serialized('restart', async () => {
        const service = this.deps.service;
        const owner = service !== undefined && (await service.installed()) ? service : this.deps.direct;
        const health = await this.deps.health();
        await owner.assertServes(health?.pid);
        if (owner === this.deps.direct) {
          const recorded = (await this.deps.restartFacts?.())?.recorded?.pid;
          const pids = [
            ...new Set([health?.pid, recorded, launched?.pid].filter((pid): pid is number => pid !== undefined)),
          ];
          for (const pid of pids) {
            // A pid that is not running is not signalled; one that runs and is not this home's daemon is refused by the stop.
            if ((await this.deps.direct.inspect({ pid })).state === 'running')
              await this.#stop(this.deps.direct, { pid });
          }
          if (pids.length === 0 && launched !== undefined)
            throw new Error('the process that was started cannot be found, so it is not proved stopped');
          if ((await this.deps.health()) !== undefined) throw new Error('a daemon still answers at its address');
          return;
        }
        const report = await owner.inspect();
        if (health !== undefined && servesOutsideSupervisor(report, health)) await this.#stop(this.deps.direct, health);
        const loaded = await owner.inspect();
        if (loaded.loaded === false && loaded.unreadable === undefined) {
          if ((await this.deps.health()) !== undefined) throw new Error('a daemon still answers at its address');
          return;
        }
        try {
          await this.#stop(owner, undefined);
        } catch (error: unknown) {
          // A job that unloaded itself between the look and the stop is stopped.
          const again = await owner.inspect();
          if (!(again.loaded === false && again.unreadable === undefined)) throw error;
          if ((await this.deps.health()) !== undefined) throw error;
        }
      });
      return { stopped: true };
    } catch (error: unknown) {
      return { stopped: false, why: error instanceof Error ? error.message : String(error) };
    }
  }

  async #pin(path: string): Promise<void> {
    const nix = this.deps.nix;
    const store = nixStorePathOf(await nix.realPath(path));
    if (store === undefined) await nix.release(this.deps.layout.nixGcRoot);
    else {
      const failed = await nix.pin(store, this.deps.layout.nixGcRoot);
      if (failed !== undefined) this.deps.out.warn(failed);
    }
  }

  async #stop(owner: IDaemonSupervisor, health: { readonly pid: number } | undefined): Promise<void> {
    await owner.assertServes(health?.pid);
    const identity = health === undefined ? undefined : await owner.identify(health.pid);
    await owner.stop({ pidHint: health?.pid, identity, escalate: false });
    const start = this.deps.clock.now();
    const policy = defaultShutdownPolicy();
    let escalated = false;
    while (true) {
      const report = await owner.inspect(health === undefined ? undefined : { pid: health.pid, identity });
      // A direct daemon is gone when THAT PROCESS (pid and start identity) has ended; silence at its address is not enough
      // (it can stop answering before it lets go of the port or the lock) and another daemon's answer there is not it.
      const ended =
        owner === this.deps.direct && health !== undefined
          ? report.state !== 'running'
          : (await this.deps.health()) === undefined && report.state !== 'running';
      if (ended) return;
      const next = decideShutdown(this.deps.clock.now() - start, escalated, policy);
      if (next === 'give-up') throw new Error('the daemon did not stop; nothing else was started');
      if (next === 'escalate') {
        await owner.stop({ pidHint: health?.pid, identity, escalate: true });
        escalated = true;
      }
      await this.deps.clock.sleep(policy.cadenceMs);
    }
  }

  /** Stop an orphan directly, then the manager only if it reports a running daemon of its own. */
  async #bringDown(owner: IDaemonSupervisor, health: LocalUpdateHealth | undefined): Promise<boolean> {
    const orphan =
      owner !== this.deps.direct && health !== undefined && servesOutsideSupervisor(await owner.inspect(), health);
    if (orphan) {
      await this.#stop(this.deps.direct, health);
      if ((await owner.inspect()).state === 'running') await this.#stop(owner, undefined);
      return true;
    }
    if (health === undefined && (await owner.inspect()).state !== 'running') return false;
    await this.#stop(owner, health);
    return true;
  }

  async #serialized(verb: 'restart' | 'install', work: () => Promise<void>): Promise<void> {
    const held: IDaemonLifecycleClaim[] = [];
    try {
      for (const lockPath of this.deps.layout.lifecycleLocks)
        held.push(
          await this.deps.locks.acquire({
            lockPath,
            verb,
            waitMs: 140_000,
            waiting: holder => this.deps.out.warn(`waiting for ${holder}`),
            reclaimed: holder => this.deps.out.warn(`reclaimed the claim of ${holder}`),
          }),
        );
      await work();
    } finally {
      for (const claim of held.reverse()) {
        const failed = await claim.release();
        if (failed !== undefined) this.deps.out.warn(failed);
      }
    }
  }
}
