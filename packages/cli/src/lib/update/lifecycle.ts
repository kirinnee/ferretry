/** The restart/install slice of today's daemon controller, using its copied supervisors and ownership checks. */
import type { DaemonLayout } from '../daemon/layout.ts';
import { nixStorePathOf } from '../daemon/nix-store.ts';
import type {
  IDaemonLifecycleClaim,
  IDaemonLifecycleLockPort,
  IDaemonSupervisor,
  IServiceDefinitionSupervisor,
  INixGcRootPort,
  LocalUpdateHealth,
} from '../daemon/ports.ts';
import { launchdThrottled, servesOutsideSupervisor } from '../daemon/probe.ts';
import { movedPortLine, portTakenSentence, type RestartFacts, restartBindOf } from '../daemon/restart-bind.ts';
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
  /** Whether nothing holds `port` on `host` right now. Absent: not asked. */
  readonly portFree?: (host: string, port: number) => Promise<boolean>;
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
  async probe(): Promise<LocalUpdateHealth | undefined> {
    return await this.deps.health();
  }
  async verifyIsolated(path: string, version: string, timeoutMs: number): Promise<void> {
    await this.deps.verifyIsolated(path, version, timeoutMs);
  }

  async staleDefinition(): Promise<string | undefined> {
    const service = this.deps.service;
    if (service === undefined || !(await service.installed())) return undefined;
    return launchdThrottled(await service.inspect()) ? 'launchd ProcessType is not Interactive' : undefined;
  }

  async restart(): Promise<void> {
    // Resolve before stopping: an absent executable must never cost the incumbent its uptime.
    const daemon = this.installed();
    await this.#serialized('restart', async () => {
      const service = this.deps.service;
      const owner = service !== undefined && (await service.installed()) ? service : this.deps.direct;
      const health = await this.deps.health();
      await owner.assertServes(health?.pid);
      await this.#pin(daemon.path);
      if (owner === service && service?.restartInPlace !== undefined) {
        if (servesOutsideSupervisor(await service.inspect(), health)) await this.#stop(this.deps.direct, health);
        await service.restartInPlace(daemon.path);
      } else {
        // The update and its rollback restart a direct daemon on the port it had, exactly as `fy daemon restart` does.
        const bind =
          owner === this.deps.direct && this.deps.restartFacts !== undefined
            ? restartBindOf(await this.deps.restartFacts(), health?.pid)
            : undefined;
        if (bind?.refusal !== undefined) throw new Error(bind.refusal);
        if (bind?.movesFrom !== undefined && bind.port !== undefined && this.deps.portFree !== undefined) {
          if (!(await this.deps.portFree(bind.host, bind.port.value)))
            throw new Error(portTakenSentence(this.deps.layout.daemonName, bind));
        }
        const moved = bind === undefined ? undefined : movedPortLine(this.deps.layout.daemonName, bind);
        if (moved !== undefined) this.deps.out.warn(moved);
        if (!(await this.#bringDown(owner, health)))
          this.deps.out.warn(`${this.deps.layout.daemonName} was not running; starting it`);
        await owner.start(
          daemon.path,
          bind === undefined ? undefined : { environment: bind.environment, argv: bind.argv },
        );
      }
    });
  }

  async installAt(path: string): Promise<void> {
    if (!this.executable(path)) throw new Error(`${path} is not an executable file`);
    await this.#serialized('install', async () => {
      const service = this.deps.service;
      if (service === undefined) throw new UnsupportedServiceManagerError();
      const health = await this.deps.health();
      await service.assertServes(health?.pid);
      if (servesOutsideSupervisor(await service.inspect(), health)) await this.#stop(this.deps.direct, health);
      await this.#pin(path);
      await service.install(path);
    });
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

  async #stop(owner: IDaemonSupervisor, health: LocalUpdateHealth | undefined): Promise<void> {
    await owner.assertServes(health?.pid);
    const identity = health === undefined ? undefined : await owner.identify(health.pid);
    await owner.stop({ pidHint: health?.pid, identity, escalate: false });
    const start = this.deps.clock.now();
    const policy = defaultShutdownPolicy();
    let escalated = false;
    while (true) {
      const report = await owner.inspect(health === undefined ? undefined : { pid: health.pid, identity });
      if ((await this.deps.health()) === undefined && report.state !== 'running') return;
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
