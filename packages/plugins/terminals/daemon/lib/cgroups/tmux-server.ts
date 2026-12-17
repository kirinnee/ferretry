import { ownCgroupPath } from './ceiling.ts';
import type { CgroupCommandPort, CgroupPlacementPort } from './ports.ts';
import { productName } from './product.ts';
import { safeUnitPart } from './scope.ts';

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
 * ═══ DECLARED GAPS ═══
 *
 * - A pane spawned BEFORE the move keeps the `PartOf=` it was given; this cannot be changed on a live unit.
 *   The move runs on the limits tick, so the window is the first tick after a server is born.
 * - A user manager that does not answer leaves the server where it is until a later tick succeeds.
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
}): readonly string[] {
  return [
    'busctl',
    '--user',
    'call',
    'org.freedesktop.systemd1',
    '/org/freedesktop/systemd1',
    'org.freedesktop.systemd1.Manager',
    'StartTransientUnit',
    'ssa(sv)a(sa(sv))',
    input.scope,
    'fail',
    '3',
    'PIDs',
    'au',
    '1',
    String(input.pid),
    'CollectMode',
    's',
    'inactive-or-failed',
    'Slice',
    's',
    input.slice,
    '0',
  ];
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
}

/** What one look did. */
export type TmuxServerPlacementOutcome =
  | { readonly kind: 'no-server' }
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

  constructor(private readonly ports: TmuxServerPlacementPorts) {}

  async ensure(): Promise<TmuxServerPlacementOutcome> {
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
    try {
      const result = await this.ports.commands.execute(adoptIntoScopeCommand({ scope, slice, pid }));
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
