import { ownCgroupPath } from './ceiling.ts';
import type { CgroupCommandPort, CgroupCommandResult, CgroupPlacementPort } from './ports.ts';
import { productName } from './product.ts';
import { GOES_ON_WITHOUT_ONE, safeUnitPart } from './scope.ts';

/**
 * THE TERMINAL SERVER GETS A SCOPE OF ITS OWN, so stopping the daemon's unit stops no pane.
 *
 * ═══ WHY ═══
 *
 * tmux built with systemd support puts every pane it spawns in a transient `tmux-spawn-<uuid>.scope`, and
 * makes that scope `PartOf=` whatever unit the tmux SERVER sits in. The daemon's server is born from the
 * daemon, so it sat in `fyd.service` — and every pane scope was `PartOf=fyd.service`. `KillMode=process` in
 * the unit stops systemd from killing the unit's own processes, but a stop still PROPAGATES through `PartOf=`:
 * on 2026-12-16 one `systemctl --user stop fyd` stopped 47 pane scopes with SIGTERM and SIGHUP, and 29 ferrets
 * exited (status 143, 129 or signal 15). A ferret that a ferret-limits scope had already moved out of its pane
 * scope survived; one launched without that scope (the user manager timed out, the Warden is exempt, limits
 * are off) did not.
 *
 * ═══ WHAT ═══
 *
 * The running server's pid is moved, by the user manager itself, into `<product>-tmux-<nonce>.scope` in the
 * daemon's own slice — once, while it still shares the daemon's cgroup. From then on every pane it spawns is
 * `PartOf=` that scope, which lives exactly as long as the server, so a daemon stop or restart leaves the panes
 * running and boot recovery re-adopts them, as the unit file always meant. Measured on systemd 255 / tmux 3.8:
 * a pane spawned after the move is `PartOf=<product>-tmux-….scope`.
 *
 * ═══ A JOB IS NOT A MOVE ═══
 *
 * `StartTransientUnit` answers with a JOB the manager runs afterwards, so an accepted call proves nothing about
 * where the pid ends up. The look that asked is not trusted: the NEXT look reads the pid's cgroup again, and a
 * server still in the daemon's own unit means the move never happened — it is said as a failure and asked for
 * again, rather than left reading as done for as long as that server lives.
 *
 * ═══ BEFORE THE FIRST PANE ═══
 *
 * A pane spawned BEFORE the move keeps the `PartOf=` it was given, and that cannot be changed on a live unit. So the
 * move is not left to a timer: the terminal port calls {@link TmuxServerPlacement.secure} before any command that can
 * START a server (`new-session`, `start-server`), which starts the server EMPTY (`exit-empty off`, so it outlives
 * the one client that made it), moves it, and waits until the manager has actually done so. Only then does the
 * command that makes the first pane run, so no pane is ever `PartOf=` the daemon's unit. The tick below stays as the
 * backstop for a server some other path started.
 *
 * ═══ NO BUS ENVIRONMENT ═══
 *
 * The kernel gives a child none of the daemon's environment, and `busctl --user` finds the manager only through
 * `XDG_RUNTIME_DIR` / `DBUS_SESSION_BUS_ADDRESS`: it answered "Failed to set bus address" on every tick, so the move
 * NEVER happened (measured 2026-12-17 on a private unit). The call therefore names the bus itself with
 * `--address=`, from the daemon's own two variables ({@link busAddressOf}).
 *
 * ═══ DECLARED GAPS ═══
 *
 * - A server that dies and is reborn by a path that does not go through the terminal port (none is known) is in the
 *   daemon's unit until the next tick, and a pane spawned in that window is `PartOf=` it.
 * - A user manager that does not answer leaves the server where it is, and is said in the daemon log and the doctor;
 *   the pane still starts (a ferret is never refused for this). The failure is believed for {@link FAILURE_BACKOFF_MS},
 *   so a wedged manager is waited on once a minute, not once per open; the tick tries again on its own. A server that
 *   exits between two reads of one look is such a failure too, so a pane born in the next minute may be unguarded.
 * - During that 60 s backoff {@link TmuxServerPlacement.secure} returns the believed failure at once and does NOT call
 *   `startEmptyServer`, so a pane opened while no server runs starts the server INSIDE the daemon's unit, and the pane is
 *   `PartOf=` that unit until the next tick moves the server (the doctor row keeps warning meanwhile).
 * - No bus (a container: neither DBUS_SESSION_BUS_ADDRESS nor XDG_RUNTIME_DIR): nothing can be moved, so the empty server
 *   is not started and the doctor does not claim a daemon stop would stop the panes.
 * - A server that already ran before an update keeps the scope it has, with systemd's own `OOMPolicy=stop`, until it is born anew.
 * - The server now outlives its last pane (`exit-empty off`): an idle empty server is the price of never having a
 *   pane born before the move.
 * - No systemd (macOS, a system without a user manager): nothing to do, and nothing is attempted.
 *
 * Pure apart from its ports.
 */

/** The scope the terminal server is moved into. */
export function tmuxServerScopeName(nonce: string): string {
  return `${productName}-tmux-${safeUnitPart(nonce)}.scope`;
}

/**
 * The user manager's own call that starts a scope around a pid that already runs (`StartTransientUnit` with
 * `PIDs=`) — the call tmux itself makes for each pane. `systemd-run --scope` cannot: it only starts new commands.
 */
export function adoptIntoScopeCommand(input: {
  readonly scope: string;
  readonly slice: string;
  readonly pid: number;
  /** The user manager's bus ({@link busAddressOf}); `--user` would need environment a child is not given. */
  readonly busAddress: string;
  /** Without {@link GOES_ON_WITHOUT_ONE}: only for a systemd before 253, which refuses it on a scope. */
  readonly older?: boolean;
  /** Processes of the old group are to follow ({@link attachToScopeCommand}): the manager refuses that on a scope without `Delegate=yes`. */
  readonly childrenFollow?: boolean;
}): readonly string[] {
  const pids = [input.pid];
  const [name = '', value = ''] = GOES_ON_WITHOUT_ONE.split('=');
  const more = [
    ...(input.older === true ? [] : [name, 's', value]),
    ...(input.childrenFollow === true ? ['Delegate', 'b', 'true'] : []),
  ];
  return [
    'busctl',
    `--address=${input.busAddress}`,
    'call',
    'org.freedesktop.systemd1',
    '/org/freedesktop/systemd1',
    'org.freedesktop.systemd1.Manager',
    'StartTransientUnit',
    'ssa(sv)a(sa(sv))',
    input.scope,
    'fail',
    String(3 + more.length / 3),
    'PIDs',
    'au',
    String(pids.length),
    ...pids.map(String),
    'CollectMode',
    's',
    'inactive-or-failed',
    'Slice',
    's',
    input.slice,
    ...more,
    '0',
  ];
}

/**
 * Runs {@link adoptIntoScopeCommand}, once more without {@link GOES_ON_WITHOUT_ONE} where the manager refuses exactly that.
 * WHY THE WORD: systemd's own rule for a scope is `stop`. A program a ferret started before tmux moved its pane stays in the
 * SERVER's scope; when it was ended for lack of memory, systemd stopped that whole scope, the server of every ferret with it
 * (measured 2026-12-28: seven of seven ferrets gone, the daemon untouched).
 */
export async function adoptIntoScope(
  execute: CgroupCommandPort['execute'],
  input: Omit<Parameters<typeof adoptIntoScopeCommand>[0], 'older'>,
): Promise<CgroupCommandResult> {
  const result = await execute(adoptIntoScopeCommand(input));
  return result.code !== 0 && result.stderr.includes('OOMPolicy')
    ? await execute(adoptIntoScopeCommand({ ...input, older: true }))
    : result;
}

/**
 * The user manager's own call that adds processes to a scope that ALREADY runs (`AttachProcessesToUnit`, systemd 244 and
 * later): what a child that started after the scope was made needs. The scope must say `Delegate=yes`. An accepted call proves nothing; only the cgroup file does.
 */
export function attachToScopeCommand(input: {
  readonly scope: string;
  readonly pids: readonly number[];
  readonly busAddress: string;
}): readonly string[] {
  return [
    'busctl',
    `--address=${input.busAddress}`,
    'call',
    'org.freedesktop.systemd1',
    '/org/freedesktop/systemd1',
    'org.freedesktop.systemd1.Manager',
    'AttachProcessesToUnit',
    'ssau',
    input.scope,
    '',
    String(input.pids.length),
    ...input.pids.map(String),
  ];
}

/**
 * Where the user manager's bus is, from the daemon's own environment: the session bus address when it names one, else
 * `$XDG_RUNTIME_DIR/bus` (where a systemd user manager always listens), else nothing.
 */
export function busAddressOf(environment: Readonly<Record<string, string | undefined>>): string | undefined {
  const address = environment.DBUS_SESSION_BUS_ADDRESS;
  if (address !== undefined && address !== '') return address;
  const runtime = environment.XDG_RUNTIME_DIR;
  return runtime?.startsWith('/') === true ? `unix:path=${runtime}/bus` : undefined;
}

/** The slice a cgroup path sits in (`…/app.slice/fyd.service` → `app.slice`), or `undefined` at a root. */
export function sliceOfCgroup(path: string): string | undefined {
  const parts = path.split('/').filter(part => part !== '');
  const parent = parts.at(-2);
  return parent?.endsWith('.slice') === true ? parent : undefined;
}

export interface TmuxServerPlacementPorts {
  /** The daemon's own cgroup path, as `/proc/self/cgroup` named it at boot. */
  readonly ownCgroup: string;
  /** The pid of the daemon's terminal server, or `undefined` while none runs. */
  readonly serverPid: () => Promise<number | undefined>;
  readonly placement: CgroupPlacementPort;
  readonly commands: CgroupCommandPort;
  readonly nonce: () => string;
  /** The user manager's bus address, or `undefined` where the daemon has none. */
  readonly busAddress: () => string | undefined;
  /** Starts the terminal server with no session and keeps it alive; false when it could not. */
  readonly startEmptyServer: () => Promise<boolean>;
  /** Waits `ms`: the manager runs the move as a job after it answers. */
  readonly pause: (ms: number) => Promise<void>;
  /** The clock, in milliseconds, that dates a failure for {@link FAILURE_BACKOFF_MS}. */
  readonly now: () => number;
}

/** How long, and how often, {@link TmuxServerPlacement.secure} waits for the manager's job to move the server. */
const SETTLE_LOOKS = 40;
const SETTLE_PAUSE_MS = 50;

/**
 * How long a failed look is believed before {@link TmuxServerPlacement.secure} tries again. Without it every pane, job
 * and ferret open pays the manager's whole answer time: up to the 10 s busctl timeout when the user manager is wedged,
 * about 2 s (the settle loop) when it accepts a move it cannot make. 60 s is two ticks of the backstop timer
 * (`LIMITS_TICK_MS`, 30 s, which keeps trying on its own): a wedged manager costs one wait a minute instead of one per
 * open, while a manager that comes back is used again within a minute. The pane still starts meanwhile, and the doctor
 * row keeps saying the failure for as long as it is the latest look.
 */
export const FAILURE_BACKOFF_MS = 60_000;

/** What one look did. */
export type TmuxServerPlacementOutcome =
  | { readonly kind: 'no-server' }
  /** The daemon has no way to reach a user manager (no bus address): nothing can be moved, and nothing is started. */
  | { readonly kind: 'no-bus' }
  /** The server is not in the daemon's cgroup: moved before, or never there. */
  | { readonly kind: 'elsewhere' }
  | { readonly kind: 'placed'; readonly scope: string }
  | { readonly kind: 'failed'; readonly reason: string };

/** Moves the daemon's terminal server out of the daemon's own unit, when it is still in it. */
export class TmuxServerPlacement {
  /**
   * The server pid the manager already accepted a move for. The move is a JOB the manager runs after it
   * answers, so for a moment the pid still reads as the daemon's — measured: a second look in that moment
   * asked again and was refused ("already loaded"). So an accepted pid that still reads as the daemon's is
   * left alone ONCE; a look after that finds it still there and says the move did not happen. A NEW server
   * (another pid) is looked at afresh.
   */
  #accepted: number | undefined;
  /** The one `secure` in flight, so ten launches at once are one move. */
  #securing: Promise<TmuxServerPlacementOutcome> | undefined;
  /** What the latest look found, for the doctor ({@link TmuxServerPlacement.latest}). */
  #latest: TmuxServerPlacementOutcome | undefined;
  /** When {@link #latest} failed, for {@link FAILURE_BACKOFF_MS}; `undefined` while the latest look did not fail. */
  #failedAt: number | undefined;

  constructor(private readonly ports: TmuxServerPlacementPorts) {}

  /** What the latest look found, or `undefined` before any. */
  latest(): TmuxServerPlacementOutcome | undefined {
    return this.#latest;
  }

  /**
   * Called before any command that can start the terminal server: makes sure the server exists, is in a scope of its
   * own, and has been seen there — so the pane that command creates is never `PartOf=` the daemon's unit. Never
   * throws and never refuses a launch: a failure is the outcome, said by the caller.
   */
  async secure(): Promise<TmuxServerPlacementOutcome> {
    const believed = this.#believedFailure();
    if (believed !== undefined) return believed;
    this.#securing ??= this.#secure().finally(() => {
      this.#securing = undefined;
    });
    return await this.#securing;
  }

  /** The latest look when it failed less than {@link FAILURE_BACKOFF_MS} ago, else `undefined`: look again. */
  #believedFailure(): TmuxServerPlacementOutcome | undefined {
    if (this.#latest?.kind !== 'failed' || this.#failedAt === undefined) return undefined;
    return this.ports.now() - this.#failedAt < FAILURE_BACKOFF_MS ? this.#latest : undefined;
  }

  async #secure(): Promise<TmuxServerPlacementOutcome> {
    // No bus, no manager to ask: starting the server empty would only leave one idle server behind for nothing.
    if (this.ports.busAddress() === undefined) return this.#remember({ kind: 'no-bus' });
    if ((await this.ports.serverPid()) === undefined && !(await this.ports.startEmptyServer())) {
      return this.#remember({ kind: 'failed', reason: 'the terminal server could not be started empty' });
    }
    const outcome = await this.ensure();
    if (outcome.kind !== 'placed') return outcome;
    const pid = await this.ports.serverPid();
    for (let look = 0; pid !== undefined && look < SETTLE_LOOKS; look += 1) {
      if ((await this.#cgroupOf(pid)) !== this.ports.ownCgroup) return outcome;
      await this.ports.pause(SETTLE_PAUSE_MS);
    }
    // Said as failed, and forgotten as accepted: the next look (after the backoff) asks the manager again.
    this.#accepted = undefined;
    return this.#remember({
      kind: 'failed',
      reason: `the user manager accepted moving terminal server ${String(pid)} but it is still in the daemon's own unit`,
    });
  }

  async #cgroupOf(pid: number): Promise<string | undefined> {
    try {
      return ownCgroupPath(await this.ports.placement.placement(pid));
    } catch {
      return undefined;
    }
  }

  #remember(outcome: TmuxServerPlacementOutcome): TmuxServerPlacementOutcome {
    this.#latest = outcome;
    this.#failedAt = outcome.kind === 'failed' ? this.ports.now() : undefined;
    return outcome;
  }

  async ensure(): Promise<TmuxServerPlacementOutcome> {
    return this.#remember(await this.#ensure());
  }

  async #ensure(): Promise<TmuxServerPlacementOutcome> {
    const pid = await this.ports.serverPid();
    if (pid === undefined) return { kind: 'no-server' };
    let where: string | undefined;
    try {
      where = ownCgroupPath(await this.ports.placement.placement(pid));
    } catch (error) {
      // The server exited between the two reads; the next look finds the next one.
      return { kind: 'failed', reason: `could not read where the terminal server runs: ${message(error)}` };
    }
    if (where !== this.ports.ownCgroup) return { kind: 'elsewhere' };
    if (pid === this.#accepted) {
      // Accepted by an earlier look and STILL in the daemon's unit: the manager's job never moved it. Forgotten, so
      // the next look asks again instead of trusting an answer that did nothing.
      this.#accepted = undefined;
      return {
        kind: 'failed',
        reason: `the user manager accepted moving terminal server ${String(pid)} but it is still in the daemon's own unit`,
      };
    }
    const scope = tmuxServerScopeName(this.ports.nonce());
    const slice = sliceOfCgroup(this.ports.ownCgroup) ?? 'app.slice';
    const busAddress = this.ports.busAddress();
    if (busAddress === undefined) return { kind: 'no-bus' };
    try {
      const result = await adoptIntoScope(argv => this.ports.commands.execute(argv), { scope, slice, pid, busAddress });
      if (result.code !== 0)
        return { kind: 'failed', reason: result.stderr.trim() || `busctl exited with status ${String(result.code)}` };
    } catch (error) {
      return { kind: 'failed', reason: message(error) };
    }
    this.#accepted = pid;
    return { kind: 'placed', scope };
  }
}

/**
 * What the daemon log says about a look, or `undefined` when there is nothing to say: said only when it
 * changes (the caller remembers the last sentence), so a refusal that repeats every tick is one line.
 */
export function placementSentence(outcome: TmuxServerPlacementOutcome): string | undefined {
  if (outcome.kind === 'placed')
    return `terminal server moved into ${outcome.scope}: a daemon stop no longer stops its panes`;
  if (outcome.kind === 'failed')
    return `terminal server is still in the daemon's own unit, so a daemon stop would stop its panes: ${outcome.reason}`;
  return undefined;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** What the terminal port asks before it lets a command start the server. */
export interface TmuxServerScopeGuard {
  secure(): Promise<unknown>;
}

/**
 * Where the terminal port finds the guard. The port is built before the host's facts are known (they are measured
 * once, asynchronously), so it holds this slot and the guard is bound into it when they are. Unbound — macOS, no user
 * manager, a test's own port — it does nothing, and a launch is never held back by it.
 */
export class TmuxServerScopeSlot {
  #guard: TmuxServerScopeGuard | undefined;

  bind(guard: TmuxServerScopeGuard): void {
    this.#guard = guard;
  }

  /** Never throws: a server that could not be moved is said by the guard, and the pane still starts. */
  async secure(): Promise<void> {
    try {
      await this.#guard?.secure();
    } catch {
      // The guard reports its own failures; whatever escaped must not refuse a launch.
    }
  }
}

/**
 * The guard for a placement that is still being worked out (it needs the host's facts, read once at boot): it waits for
 * them, so a command that starts the server in the first instant is held until the placement exists, not let through
 * unguarded. Resolves to nothing where there is no placement to ask (macOS, no user manager). `report` is told each
 * outcome the placement reaches.
 */
export function guardAwaiting(
  placement: Promise<Pick<TmuxServerPlacement, 'secure'> | undefined>,
  report: (outcome: TmuxServerPlacementOutcome) => void,
): TmuxServerScopeGuard {
  return {
    secure: async () => {
      const ready = await placement;
      if (ready !== undefined) report(await ready.secure());
    },
  };
}

/** The doctor row about the terminal server's scope: the shape of the kernel's `DoctorFinding`, without importing it. */
export interface TmuxScopeFinding {
  readonly state: 'ok' | 'warn';
  readonly detail: string;
  readonly fix?: string;
  readonly requirement: 'capability';
}

/**
 * What the doctor says of the latest look at the terminal server: nothing before any look or while no server runs; fine
 * once it is in a scope of its own; and a WARNING, with the manager's own reason and the remedy, when it could not be
 * moved — because then a daemon stop or restart WOULD stop every pane, and the person reading must not learn that the hard way.
 */
export function tmuxScopeFinding(outcome: TmuxServerPlacementOutcome | undefined): TmuxScopeFinding | undefined {
  if (outcome === undefined || outcome.kind === 'no-server') return undefined;
  // Nothing to warn of: with no bus there is no user manager to ask, so nothing is moved and no scope is involved.
  if (outcome.kind === 'no-bus')
    return {
      state: 'ok',
      detail:
        'the daemon has no user manager bus (neither DBUS_SESSION_BUS_ADDRESS nor XDG_RUNTIME_DIR), so the terminal server is left where it starts and nothing is moved',
      requirement: 'capability',
    };
  if (outcome.kind === 'failed')
    return {
      state: 'warn',
      detail: `the terminal server is in the daemon's own unit, so a daemon stop or restart would stop every pane: ${outcome.reason}`,
      fix: 'check that `systemctl --user show-environment` answers for this account (a user manager is running), then restart the daemon; open terminals are not moved',
      requirement: 'capability',
    };
  return {
    state: 'ok',
    detail: 'the terminal server runs in a scope of its own: a daemon stop or restart stops no pane',
    requirement: 'capability',
  };
}
