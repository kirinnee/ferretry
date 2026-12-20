import type { Clock, FencedPath, Log } from '@ferretry/kernel/contract';
import { milliseconds, minutes } from '@ferretry/std';
import type { PluginChannel } from './channel.ts';
import { type ProxyRequest, type ProxyResponse, RunningVersion, type RunningOptions } from './running.ts';
import type { AddedDaemonHooks } from './daemon-hooks.ts';
import type { LiveDaemonHooks } from './live-hooks.ts';
import type { PluginLimits } from './os-limits.ts';

/** What starting one approved version needs; the launcher hosts its checked snapshot in an empty daemon-owned folder. */
export interface LaunchSpec {
  readonly id: string;
  readonly version: string;
  readonly hash: string;
  /** The BUILT daemon file of the approved copy (`<hash>.daemon.js`), an absolute path: the one file the process runs. */
  readonly entry: string;
  /** The approved copy's folder, retained for policy/build context; never used as the child's working folder. */
  readonly cwd: FencedPath;
  /** Re-read durable approval and return a private snapshot of its exact built executable. */
  readonly load: () => Promise<Uint8Array>;
  readonly hooks?: AddedDaemonHooks;
  readonly limits?: PluginLimits;
  /** Re-read the durable approval for this hash before every hook, including scheduled jobs. */
  readonly approved?: () => Promise<boolean>;
}

/** Starts a plugin's process and hands back its channel. The Bun child is one adapter; a test's fake is another. */
export interface Launcher {
  /** Prepare the trusted host, then authorize immediately before releasing executable bytes to it. */
  start(spec: LaunchSpec, authorize: () => Promise<Uint8Array>, current?: () => boolean): Promise<PluginChannel>;
}

export interface SupervisorDeps {
  readonly hooks?: LiveDaemonHooks;
  readonly launcher: Launcher;
  readonly clock: Pick<Clock, 'after' | 'nowMs'>;
  readonly log: Log;
  /** Told whenever a plugin starts, switches version, stops or is parked: the list changed. */
  readonly changed: () => void;
  /** Told once when a plugin is parked, with the sentence the owner reads. */
  readonly parked: (id: string, reason: string) => void;
  readonly running?: RunningOptions;
  /** Crashes inside `window` that park a plugin. Default 3 in 10 minutes. */
  readonly crashes?: { readonly limit: number; readonly windowMs: number; readonly restartDelayMs: number };
}

const DEFAULT_CRASHES = { limit: 3, windowMs: minutes(10), restartDelayMs: 1000 } as const;

export interface RuntimeStatus {
  readonly running?: { readonly version: string; readonly hash: string };
  /** The last start or run error, shown on the plugin's row while the old version keeps running. */
  readonly error?: string;
  /** Why the plugin stopped being restarted. */
  readonly parked?: string;
  readonly crashes: number;
}

interface Slot {
  generation: number;
  wanted?: string;
  current?: { readonly spec: LaunchSpec; readonly version: RunningVersion };
  /** Retained across a crash while an unproven replacement is starting. */
  proven?: { readonly spec: LaunchSpec; readonly switched?: () => void };
  error?: string;
  parked?: string;
  /** When each crash in the window happened. */
  crashedAt: number[];
  /** Serializes this plugin's starts and stops. */
  queue: Promise<void>;
  /** A restart waiting on its delay. */
  restart?: () => void;
}

/** The plugin is not running: it has not been approved, it is parked, or its process ended. */
export class NotRunningError extends Error {
  override readonly name = 'NotRunningError';
}

/**
 * THE LIFE OF EACH ADDED PLUGIN'S PROCESS (docs/code-plugins.md, "Own process").
 *
 *  - A new version starts BESIDE the old one, and only when it says `ready` is it switched in and the old one stopped, so
 *    a reload never leaves a gap. A version that fails to start leaves the old one running, with the error on the row.
 *  - A process that ends by itself is restarted; the third end inside ten minutes parks the plugin with a reason, and it
 *    stays parked until the owner approves a newer version or removes it.
 *
 * Nothing here decides WHICH version runs: it is told. Only an approved hash is ever handed to `activate`.
 */
export class Supervisor {
  readonly #deps: SupervisorDeps;
  readonly #slots = new Map<string, Slot>();
  readonly #crashes: NonNullable<SupervisorDeps['crashes']>;

  constructor(deps: SupervisorDeps) {
    this.#deps = deps;
    this.#crashes = deps.crashes ?? DEFAULT_CRASHES;
  }

  #slot(id: string): Slot {
    let slot = this.#slots.get(id);
    if (slot === undefined) {
      slot = { generation: 0, crashedAt: [], queue: Promise.resolve() };
      this.#slots.set(id, slot);
    }
    return slot;
  }

  /** Runs `work` after this plugin's earlier starts and stops. */
  #serial(slot: Slot, work: () => Promise<void>): Promise<void> {
    const next = slot.queue.then(work, work);
    slot.queue = next.catch(() => undefined);
    return next;
  }

  status(id: string): RuntimeStatus {
    const slot = this.#slots.get(id);
    return {
      ...(slot?.current === undefined
        ? {}
        : { running: { version: slot.current.spec.version, hash: slot.current.spec.hash } }),
      ...(slot?.error === undefined ? {} : { error: slot.error }),
      ...(slot?.parked === undefined ? {} : { parked: slot.parked }),
      crashes: slot?.crashedAt.length ?? 0,
    };
  }

  logs(id: string): readonly string[] {
    return this.#slots.get(id)?.current?.version.logs() ?? [];
  }

  /**
   * Makes `spec` the running version of its plugin. A newer approval clears a parking: the owner said yes to different
   * code. Resolves when the switch is done or the start failed (the failure is on {@link status}, not thrown).
   */
  activate(spec: LaunchSpec, switched?: () => void): Promise<void> {
    const slot = this.#slot(spec.id);
    this.#invalidate(slot);
    const generation = slot.generation;
    slot.wanted = spec.hash;
    return this.#serial(slot, async () => {
      if (!this.#wanted(slot, spec, generation)) return;
      if (slot.current?.spec.hash === spec.hash) return;
      slot.parked = undefined;
      slot.crashedAt = slot.current === undefined ? [] : slot.crashedAt;
      await this.#start(slot, spec, generation, switched);
    });
  }

  #invalidate(slot: Slot): void {
    slot.generation += 1;
    slot.restart?.();
    slot.restart = undefined;
  }

  #wanted(slot: Slot, spec: LaunchSpec, generation: number): boolean {
    return this.#slots.get(spec.id) === slot && slot.generation === generation && slot.wanted === spec.hash;
  }

  async #start(slot: Slot, spec: LaunchSpec, generation: number, switched?: () => void): Promise<void> {
    let candidate: RunningVersion | undefined;
    try {
      // The one launch gate, including automatic retries. Adapters call it after their asynchronous preparation.
      const channel = await this.#deps.launcher.start(
        spec,
        async () => {
          const bytes = await spec.load();
          if (!this.#wanted(slot, spec, generation)) throw new Error('this plugin launch was superseded');
          return bytes;
        },
        () => this.#wanted(slot, spec, generation),
      );
      candidate = new RunningVersion(channel, this.#deps.clock, this.#deps.running);
      await candidate.ready();
      if (!this.#wanted(slot, spec, generation)) {
        candidate.kill();
        return;
      }
      if (!candidate.running) throw new Error('the plugin ended as it became ready');
      const ready = candidate;
      this.#deps.hooks?.replace(
        spec.id,
        spec.hooks ?? { commands: [], tools: [], jobs: [] },
        async request => {
          const approved = await spec.approved?.();
          if (approved !== true || slot.current?.version !== ready)
            throw new Error('the plugin is no longer the approved running version');
          return await ready.request(request);
        },
        slot.current?.version.ended,
      );
    } catch (error) {
      candidate?.kill();
      if (!this.#wanted(slot, spec, generation)) return;
      const message = error instanceof Error ? error.message : String(error);
      slot.error = `version ${spec.version} did not start: ${message}`;
      this.#deps.log.warn('plugin version failed to start', { plugin: spec.id, version: spec.version });
      // A start that fails with nothing running is a crash for the window; with an old version still serving it is not.
      if (slot.current !== undefined) slot.wanted = slot.current.spec.hash;
      else {
        const fallback = slot.proven ?? { spec, switched };
        slot.wanted = fallback.spec.hash;
        this.#crashed(slot, fallback.spec, message, fallback.switched);
      }
      this.#deps.changed();
      return;
    }
    const previous = slot.current;
    slot.restart?.();
    slot.restart = undefined;
    slot.current = { spec, version: candidate };
    slot.proven = { spec, switched };
    slot.error = undefined;
    // The service publishes the same version's routes/client bytes in this turn, before any list-changed event.
    switched?.();
    void candidate.ended.then(reason => this.#ended(slot, spec, candidate as RunningVersion, reason, switched));
    this.#deps.changed();
    await previous?.version.stop();
  }

  #ended(slot: Slot, spec: LaunchSpec, version: RunningVersion, reason: string, switched?: () => void): void {
    // Replaced or stopped on purpose: nothing to restart.
    if (this.#slots.get(spec.id) !== slot || slot.current?.version !== version) return;
    this.#deps.hooks?.remove(spec.id);
    slot.current = undefined;
    slot.error = `the plugin ended: ${reason}`;
    this.#crashed(slot, spec, reason, switched);
    this.#deps.changed();
  }

  #crashed(slot: Slot, spec: LaunchSpec, reason: string, switched?: () => void): void {
    const generation = slot.generation;
    if (!this.#wanted(slot, spec, generation)) return;
    const now = this.#deps.clock.nowMs();
    slot.crashedAt = [...slot.crashedAt.filter(at => now - at < this.#crashes.windowMs), now];
    if (slot.crashedAt.length >= this.#crashes.limit) {
      slot.parked = `parked after ${String(slot.crashedAt.length)} crashes in ${String(this.#crashes.windowMs / 60_000)} minutes; the last: ${reason}`;
      this.#deps.log.warn('plugin parked', { plugin: spec.id });
      this.#deps.parked(spec.id, slot.parked);
      return;
    }
    slot.restart = this.#deps.clock.after(milliseconds(this.#crashes.restartDelayMs), () => {
      slot.restart = undefined;
      void this.#serial(slot, async () => {
        // A timer may already have queued this behind a swap or stop. Recheck AT THE FRONT, not just at enqueue.
        if (this.#wanted(slot, spec, generation) && slot.parked === undefined && slot.current === undefined)
          await this.#start(slot, spec, generation, switched);
      });
    });
  }

  /** Stops the plugin and forgets it (removal, or an approval taken back). */
  stop(id: string): Promise<void> {
    const slot = this.#slots.get(id);
    if (slot === undefined) return Promise.resolve();
    this.#invalidate(slot);
    const generation = slot.generation;
    slot.wanted = undefined;
    return this.#serial(slot, async () => {
      this.#deps.hooks?.remove(id);
      const running = slot.current;
      slot.current = undefined;
      slot.proven = undefined;
      if (slot.generation === generation && this.#slots.get(id) === slot) this.#slots.delete(id);
      await running?.version.stop();
      this.#deps.changed();
    });
  }

  /** Stops every plugin (the daemon is stopping). */
  async stopAll(): Promise<void> {
    await Promise.all([...this.#slots.keys()].map(async id => await this.stop(id)));
  }

  async request(id: string, request: ProxyRequest, hash?: string): Promise<ProxyResponse> {
    const running = this.#slots.get(id)?.current;
    if (running === undefined) throw new NotRunningError(`the plugin ${id} is not running`);
    if (hash !== undefined && running.spec.hash !== hash)
      throw new NotRunningError(`the plugin ${id} changed while the request was read`);
    if (running.spec.approved !== undefined && !(await running.spec.approved()))
      throw new NotRunningError(`the plugin ${id} is no longer approved`);
    if (this.#slots.get(id)?.current !== running)
      throw new NotRunningError(`the plugin ${id} changed while approval was checked`);
    return await running.version.request(request);
  }
}
