/**
 * Removing the slice of a ferret that has ended.
 *
 * WHY. Each ferret gets a systemd user slice (`<product>_fleet-<id>.slice`) with drop-ins under
 * `/run/user/<uid>/systemd/user.control`, and an EMPTY slice stays active, so nobody ever removes either. They pile up
 * (11,696 on one machine, 14 in use); this puts a bounded, careful end to them.
 *
 * THE DANGER. Stopping a slice kills everything in it. So a slice is touched only when ALL of these hold, each read at
 * the moment of acting and never remembered from earlier:
 *  - its name maps back to a ferret THIS daemon knows (an older daemon, or a stranger, may use the same names), and that
 *    ferret is ended;
 *  - it is never the fleet's or the browser's own slice (those names map to no ferret);
 *  - the ferret's launch lock is held, the same lock a launch holds while it prepares that slice, and no launch prepared it
 *    in the last ten minutes (the real scope starts a moment after the launch is planned);
 *  - it has no child group and `cgroup.events` says `populated 0`.
 * Anything unknown leaves the slice where it is.
 *
 * GENTLY. A few per tick, never a storm. A slice that could not be removed, or was not safe to, is looked at again later
 * (five minutes, doubling to an hour), not on every tick.
 */
import { failureText } from './apply.ts';
import type { CgroupCommandPort } from './ports.ts';
import { ferretSliceName, sessionOfSlice } from './scope.ts';

/** One ferret's lock, shared by the launch planner and this reaper, and the time of its latest launch. */
export class FerretLocks {
  private readonly tails = new Map<string, Promise<unknown>>();
  private readonly launched = new Map<string, number>();

  /** Runs `act` once every earlier act on the same ferret has finished; a failure never blocks the next. */
  async run<T>(ferret: string, act: () => Promise<T>): Promise<T> {
    const before = this.tails.get(ferret) ?? Promise.resolve();
    const mine = before.then(act, act);
    const tail = mine.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(ferret, tail);
    try {
      return await mine;
    } finally {
      if (this.tails.get(ferret) === tail) this.tails.delete(ferret);
    }
  }

  markLaunch(ferret: string, at: number): void {
    this.launched.set(ferret, at);
  }

  launchedAt(ferret: string): number | undefined {
    return this.launched.get(ferret);
  }
}

/** What a slice holds right now: `gone` (no group), `empty` (a group with nothing in it), `busy`, or `unknown`. */
export type SliceLook = 'gone' | 'empty' | 'busy' | 'unknown';

export interface LeftoverSlicesPort {
  /** Unit names of ferret slices that still have configuration (drop-ins) on this host. */
  names(): Promise<readonly string[]>;
  look(slice: string): Promise<SliceLook>;
}

export interface SliceReaperPorts {
  readonly slices: LeftoverSlicesPort;
  readonly commands: CgroupCommandPort;
  /** Ids of the ferrets this daemon knows to be ended. */
  readonly ended: () => Promise<ReadonlySet<string>>;
  /** Whether this ferret is ended, asked afresh. An unknown ferret is not. */
  readonly stillEnded: (ferret: string) => Promise<boolean>;
  readonly locks: FerretLocks;
  readonly now: () => number;
  readonly warn?: (message: string) => void;
}

/**
 * Every systemctl call carries `--no-reload`: without it `revert` makes systemd reload the whole user manager, which on a loaded
 * machine takes minutes and answers nothing meanwhile, so launches in that time would time out and start without limits.
 */
const systemctl = (verb: 'stop' | 'revert', slice: string): readonly string[] => [
  'systemctl',
  '--user',
  '--no-reload',
  verb,
  slice,
];

/** Slices dealt with per tick. */
export const REAP_BATCH = 5;
/** A launch this recent may still be about to start its scope in the slice. */
export const LAUNCH_GRACE_MS = 10 * 60_000;
const RETRY_FIRST_MS = 5 * 60_000;
const RETRY_LAST_MS = 60 * 60_000;
/** One tick stops starting new removals after this long, so a slow manager cannot hold the timer. */
const TICK_BUDGET_MS = 15_000;

export interface ReapTick {
  readonly removed: number;
  /** Left for later: unsafe, unknown or refused. */
  readonly left: number;
}

export class SliceReaper {
  private readonly later = new Map<string, { readonly at: number; readonly misses: number }>();

  constructor(private readonly ports: SliceReaperPorts) {}

  async tick(): Promise<ReapTick> {
    const { slices, now } = this.ports;
    const names = await slices.names().catch(() => [] as readonly string[]);
    const ended = await this.ports.ended().catch(() => new Set<string>());
    const started = now();
    let tried = 0;
    let removed = 0;
    let left = 0;
    const present = new Set(names);
    for (const name of this.later.keys()) if (!present.has(name)) this.later.delete(name);
    for (const name of names) {
      if (tried >= REAP_BATCH || now() - started > TICK_BUDGET_MS) break;
      const ferret = sessionOfSlice(name);
      // Only the exact name this daemon would give that ferret: a lookalike spelling is somebody else's.
      if (ferret === undefined || ferretSliceName(ferret) !== name || !ended.has(ferret)) continue;
      if ((this.later.get(name)?.at ?? 0) > now()) continue;
      tried += 1;
      const outcome = await this.ports.locks.run(ferret, async () => await this.reap(ferret, name));
      if (outcome === 'removed') removed += 1;
      else if (outcome === 'left') left += 1;
    }
    return { removed, left };
  }

  private async reap(ferret: string, slice: string): Promise<'removed' | 'left' | 'skipped'> {
    const { commands, locks, now } = this.ports;
    if (!(await this.ports.stillEnded(ferret).catch(() => false))) return 'skipped';
    const launched = locks.launchedAt(ferret);
    if (launched !== undefined && now() - launched < LAUNCH_GRACE_MS) return 'skipped';
    const look = await this.ports.slices.look(slice).catch((): 'unknown' => 'unknown');
    if (look === 'busy' || look === 'unknown') return this.leave(slice);
    try {
      if (look === 'empty') {
        const stopped = await commands.execute(systemctl('stop', slice));
        if (stopped.code !== 0) return this.leave(slice, stopped.stderr.trim() || `stop exited ${stopped.code}`);
      }
      // `revert` removes the runtime drop-ins `set-property --runtime` wrote, which `stop` leaves behind.
      const reverted = await commands.execute(systemctl('revert', slice));
      if (reverted.code !== 0) return this.leave(slice, reverted.stderr.trim() || `revert exited ${reverted.code}`);
    } catch (error) {
      return this.leave(slice, failureText(error));
    }
    this.later.delete(slice);
    return 'removed';
  }

  private leave(slice: string, why?: string): 'left' {
    const misses = (this.later.get(slice)?.misses ?? 0) + 1;
    this.later.set(slice, {
      at: this.ports.now() + Math.min(RETRY_FIRST_MS * 2 ** (misses - 1), RETRY_LAST_MS),
      misses,
    });
    if (why !== undefined) this.ports.warn?.(`could not remove the limits slice of an ended ferret: ${why}`);
    return 'left';
  }
}
