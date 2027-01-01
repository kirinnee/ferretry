import { ownCgroupPath } from './ceiling.ts';
import type { CgroupCommandPort, CgroupPlacementPort } from './ports.ts';
import { adoptIntoScope, attachToScopeCommand } from './tmux-server.ts';

/**
 * A PANE THAT TMUX TOOK OUT OF ITS FERRET'S GROUP IS PUT BACK, OR SAID.
 *
 * tmux built with systemd support (Ubuntu's, Debian's) gives every pane it spawns a `tmux-spawn-<uuid>.scope` of its own. Our
 * wrapper (`systemd-run --scope --slice=<the ferret's slice>`) puts the pane into the ferret's group too, and which of the two
 * movers is later wins: about 1 pane in 100 on a busy computer ended in tmux's scope, outside the ferret's memory cap, CPU
 * share and own kill, and nothing said so. The wrapper cannot know whether the tmux in use does this, so the START looks
 * (the runner has the pane's pid and the scope it asked for): right away, about a second and a half later and ten seconds after that, and a pane
 * that is not in its scope is moved back with the user manager's own call, then looked at again. An accepted call proves
 * nothing: only the pane's cgroup file does.
 *
 * - A slow wrapper is not a stray: the pane's program is first `env`, then `systemd-run`, and only then the harness (each by exec,
 *   the same number), and under load `systemd-run` can still be asking after a second. The look therefore waits (every 250 ms, 60 s
 *   at most, then "not known") until the harness runs — a pane that still carries tmux's own name (between its fork and its exec)
 *   has not started either, and the program is read again after the 1.5 s — and ONLY a pane that stands in a `tmux-spawn-*.scope` is ever moved: any other
 *   foreign group is left where it is.
 * - The pane is moved ALONE first (one child that ended meanwhile would make the manager refuse a call that names it), and its start
 *   time is read at the FIRST look: a different one later is another process, never moved. Once the pane stands in its new scope
 *   the answer is always "moved" with that scope: the processes under it (a tmux scope holds one pane's tree) are attached
 *   afterwards, a refused attach is tried once per child, and what stays behind is one line, never a stray.
 * - A pane that ended meanwhile is not a stray and is never said.
 * - A look that cannot be read is "not known", never "ok".
 * - Nothing is ever killed or restarted.
 */

/** The wait between the two looks: tmux's own scope came 1.1 ms later in the one stray measured; a busy computer is slower. */
export const SECOND_LOOK_MS = 1_500;
/** And once more after a longer wait: on a full computer the user manager comes to tmux's request seconds after it took it, and the pane leaves then. */
export const THIRD_LOOK_MS = 10_000;
/** Nobody waits for this look, so a move the manager answers late (a busy computer) is still waited for: 10 s. */
const SETTLE_LOOKS = 200;
const SETTLE_MS = 50;
/** While the pane still runs the launch wrapper (`env`, then `systemd-run`) its own placement is not done: look again every 250 ms, 60 s at most. */
const WRAPPER_LOOK_MS = 250;
const WRAPPER_WAIT_MS = 60_000;
const WRAPPER_PROGRAMS: ReadonlySet<string> = new Set(['env', 'systemd-run']);
/** Between tmux's fork and its exec the pane still carries tmux's own name (`tmux: server`): it has not started yet either. */
const notStarted = (program: string): boolean => program.startsWith('tmux') || WRAPPER_PROGRAMS.has(program);
const STILL_STARTING = 'the launch wrapper was still starting after 60 s, so the pane was not looked at';
/** The one foreign group a pane is ever moved out of: tmux's own, `tmux-spawn-<id>.scope`. */
const TMUX_SCOPE = /^tmux-spawn-[^/]+\.scope$/u;
/** How far up the parents a process is followed to prove it is the pane's. */
const MAX_DEPTH = 64;

/** What the kernel says of one program that runs. */
export interface PaneProcess {
  readonly ppid: number;
  /** The start time in clock ticks, as a decimal string: with the number it names exactly ONE of them. */
  readonly start: string;
  /** The program name the kernel shows (`/proc/<pid>/comm`): `env` and `systemd-run` while the launch wrapper is still asking. */
  readonly comm: string;
}

export interface PaneProcessPort {
  /** The numbers of the processes in one cgroup (its `cgroup.procs`). Throws when it cannot be read; a group that is gone is empty. */
  members(cgroup: string): Promise<readonly number[]>;
  /** A live process's parent and start; `undefined` when it is gone. */
  identity(pid: number): Promise<PaneProcess | undefined>;
}

export interface PanePlacementPorts {
  readonly placement: CgroupPlacementPort;
  readonly processes: PaneProcessPort;
  readonly commands: CgroupCommandPort;
  readonly busAddress: () => string | undefined;
  readonly nonce: () => string;
  readonly pause: (ms: number) => Promise<void>;
}

/** What one start asks to have looked at. */
export interface PaneStart {
  readonly ferret: string;
  readonly pid: number;
  /** The scope the wrapper asked for (`--unit=`). */
  readonly scope: string;
  /** The ferret's slice (`--slice=`): the new scope goes in the same one, so it carries the same limits. */
  readonly slice: string;
  /** A new scope's name with the same shape as the wrapper's, for one nonce. */
  readonly scopeFor: (nonce: string) => string;
}

/** One process, named exactly: its number and its start. */
export interface NamedProcess {
  readonly pid: number;
  readonly start: string;
}

/** What a pane that was put back could not take along: the line for the log, and which processes. */
export interface LeftOutside {
  readonly line: string;
  readonly programs: readonly NamedProcess[];
}

export type PaneOutcome =
  /** In its own scope at every look. */
  | { readonly kind: 'ours' }
  /** Put back: the scope the pane now runs in, which is the one a stop must read. From here on the answer is ALWAYS this one; `left` is one line about a child that stayed behind. */
  | { readonly kind: 'moved'; readonly scope: string; readonly left?: LeftOutside }
  /** The pane ended meanwhile: nothing to say. */
  | { readonly kind: 'ended' }
  /** The place could not be read: not known, never ok. */
  | { readonly kind: 'not-known'; readonly reason: string }
  /** Not in its scope, and could not be put back (or the call was accepted and the cgroup still says no). */
  | { readonly kind: 'stray'; readonly reason: string };

/** The start time the pane's number had at the first read. */
interface Bound {
  start?: string;
}

type Where = 'ours' | 'gone' | { readonly other: string } | { readonly unreadable: string };

export class PanePlacementGuard {
  constructor(private readonly ports: PanePlacementPorts) {}

  /** Never throws. */
  async check(look: PaneStart): Promise<PaneOutcome> {
    try {
      return await this.#check(look);
    } catch (error) {
      return { kind: 'not-known', reason: error instanceof Error ? error.message : String(error) };
    }
  }

  async #check(look: PaneStart): Promise<PaneOutcome> {
    const waited = { ms: 0 };
    // The pane's number is bound to its start time at the FIRST read: a different start later is another process (ended).
    const bound: Bound = {};
    const reached = await this.#harnessRuns(look.pid, waited, bound);
    if (reached === 'ended') return { kind: 'ended' };
    if (reached === 'still') return { kind: 'not-known', reason: STILL_STARTING };
    const first = await this.#where(look);
    if (first === 'gone') return { kind: 'ended' };
    for (const wait of [SECOND_LOOK_MS, THIRD_LOOK_MS]) {
      await this.ports.pause(wait);
      // The program is read once more: a pane that is tmux, env or systemd-run AGAIN is never moved, it is waited for (the same 60 s).
      const again = await this.#harnessRuns(look.pid, waited, bound);
      if (again === 'ended') return { kind: 'ended' };
      if (again === 'still') return { kind: 'not-known', reason: STILL_STARTING };
      const now = await this.#where(look);
      if (now === 'gone') return { kind: 'ended' };
      if (now === 'ours') continue;
      if ('unreadable' in now) return { kind: 'not-known', reason: now.unreadable };
      const group = now.other.split('/').pop() ?? '';
      if (!TMUX_SCOPE.test(group))
        return { kind: 'not-known', reason: `the pane stands in ${group}, which is not tmux's; it was left there` };
      return await this.#putBack(look, now.other, bound);
    }
    return { kind: 'ours' };
  }

  /** Waits while the pane has not started its harness yet (still tmux, env or systemd-run); `waited` is the one 60 s the whole look may spend. */
  async #harnessRuns(pid: number, waited: { ms: number }, bound: Bound): Promise<'ready' | 'still' | 'ended'> {
    for (;;) {
      const now = await this.ports.processes.identity(pid);
      if (now === undefined) return 'ended';
      bound.start ??= now.start;
      if (now.start !== bound.start) return 'ended';
      if (!notStarted(now.comm)) return 'ready';
      if (waited.ms >= WRAPPER_WAIT_MS) return 'still';
      await this.ports.pause(WRAPPER_LOOK_MS);
      waited.ms += WRAPPER_LOOK_MS;
    }
  }

  async #where(look: PaneStart): Promise<Where> {
    let text: string;
    try {
      text = await this.ports.placement.placement(look.pid);
    } catch (error) {
      // Gone, or unreadable: only the process table can tell them apart.
      const alive = await this.ports.processes.identity(look.pid).catch(() => undefined);
      return alive === undefined ? 'gone' : { unreadable: error instanceof Error ? error.message : String(error) };
    }
    const path = ownCgroupPath(text);
    if (path === undefined) return { unreadable: 'the pane has no cgroup v2 path' };
    return path.split('/').includes(look.scope) ? 'ours' : { other: path };
  }

  async #putBack(look: PaneStart, from: string, bound: Bound): Promise<PaneOutcome> {
    const { processes } = this.ports;
    const bus = this.ports.busAddress();
    if (bus === undefined)
      return { kind: 'stray', reason: 'the daemon has no user manager bus, so the pane cannot be moved back' };
    const pane = await processes.identity(look.pid);
    if (pane === undefined || pane.start !== bound.start) return { kind: 'ended' };
    const scope = look.scopeFor(this.ports.nonce());
    // The pane ALONE first: one child that ended meanwhile would make the manager refuse the whole call, and the pane must not wait on it.
    const result = await adoptIntoScope(argv => this.#call(argv), {
      scope,
      slice: look.slice,
      pid: look.pid,
      busAddress: bus,
      childrenFollow: true,
    });
    if (result.code !== 0) {
      const now = await processes.identity(look.pid);
      if (now === undefined || now.start !== bound.start) return { kind: 'ended' };
      return {
        kind: 'stray',
        reason: result.stderr.trim() || `the user manager refused the move (status ${String(result.code)})`,
      };
    }
    const settled = await this.#settle(look.pid, scope);
    if (settled === 'gone') return { kind: 'ended' };
    if (settled !== 'ours')
      return { kind: 'stray', reason: 'the user manager accepted the move but the pane is still not in its scope' };
    // From here on the pane IS ours: the answer is always "moved" with its scope, whatever the children do.
    const left = await this.#bringChildren(look, pane, from, scope, bus);
    return left === undefined ? { kind: 'moved', scope } : { kind: 'moved', scope, left };
  }

  /** The user manager's call, whatever it says: a refusal is a result with the manager's words, never a throw. */
  async #call(argv: readonly string[]) {
    return await this.ports.commands.execute(argv).catch((error: unknown) => ({
      code: 1,
      stdout: '',
      stderr: error instanceof Error ? error.message : String(error),
    }));
  }

  /** The processes under the pane that stayed in the old group follow it; what cannot is one line, never a stray. */
  async #bringChildren(
    look: PaneStart,
    pane: PaneProcess,
    from: string,
    scope: string,
    bus: string,
  ): Promise<LeftOutside | undefined> {
    const under = await this.#stillSame(await this.#descendants(look.pid, pane, from));
    if (under.length === 0) return undefined;
    const together = await this.#call(
      attachToScopeCommand({ scope, pids: under.map(each => each.pid), busAddress: bus }),
    );
    const refused = new Map<number, string>();
    if (together.code !== 0) {
      // One child that ended makes the manager refuse the whole call: once more, child by child.
      for (const each of await this.#stillSame(under)) {
        const one = await this.#call(attachToScopeCommand({ scope, pids: [each.pid], busAddress: bus }));
        if (one.code !== 0 && (await this.#stillSame([each])).length > 0)
          refused.set(each.pid, one.stderr.trim() || `status ${String(one.code)}`);
      }
    }
    // A refused child is not waited for; the rest share ONE wait, so the pane's new scope is not held back child by child.
    const accepted = (await this.#stillSame(under)).map(each => each.pid).filter(pid => !refused.has(pid));
    for (const pid of await this.#settleAll(accepted, scope)) refused.set(pid, 'still outside after the move');
    return refused.size === 0
      ? undefined
      : {
          line: `${String(refused.size)} process(es) under the pane stayed in the old group (${[...refused].map(([pid, words]) => `${String(pid)}: ${words}`).join('; ')})`,
          programs: under.filter(each => refused.has(each.pid)),
        };
  }

  /** The processes of the old group that stand under the pane (its children, theirs...), each with its start. */
  async #descendants(
    pane: number,
    paneIdentity: PaneProcess,
    group: string,
  ): Promise<readonly { readonly pid: number; readonly start: string }[]> {
    const members = await this.ports.processes.members(group).catch(() => [] as readonly number[]);
    const found: { pid: number; start: string }[] = [];
    for (const pid of members) {
      if (pid === pane) continue;
      const own = await this.ports.processes.identity(pid);
      if (own === undefined) continue;
      let parent = own.ppid;
      let reaches = false;
      for (let depth = 0; depth < MAX_DEPTH && parent > 1; depth += 1) {
        if (parent === pane) {
          reaches = true;
          break;
        }
        const next = await this.ports.processes.identity(parent);
        if (next === undefined) break;
        parent = next.ppid;
      }
      // Only what descends from THIS pane (whose start is the one read): never the group's other members.
      if (reaches && (await this.ports.processes.identity(pane))?.start === paneIdentity.start)
        found.push({ pid, start: own.start });
    }
    return found;
  }

  async #stillSame(
    list: readonly { readonly pid: number; readonly start: string }[],
  ): Promise<readonly { readonly pid: number; readonly start: string }[]> {
    const kept: { pid: number; start: string }[] = [];
    for (const each of list) {
      const now = await this.ports.processes.identity(each.pid);
      if (now !== undefined && now.start === each.start) kept.push({ pid: each.pid, start: each.start });
    }
    return kept;
  }

  /** One look at where a process stands: in the scope, elsewhere, or gone. */
  async #standsIn(pid: number, scope: string): Promise<'ours' | 'other' | 'gone'> {
    try {
      const path = ownCgroupPath(await this.ports.placement.placement(pid));
      return path?.split('/').includes(scope) === true ? 'ours' : 'other';
    } catch {
      return (await this.ports.processes.identity(pid)) === undefined ? 'gone' : 'other';
    }
  }

  /** The manager runs the move as a job after it answers: look until the cgroup file says it is done. */
  async #settle(pid: number, scope: string): Promise<'ours' | 'other' | 'gone'> {
    for (let look = 0; look < SETTLE_LOOKS; look += 1) {
      const where = await this.#standsIn(pid, scope);
      if (where !== 'other') return where;
      await this.ports.pause(SETTLE_MS);
    }
    return await this.#standsIn(pid, scope);
  }

  /** The same for several processes with ONE shared wait: what is still outside when it runs out. */
  async #settleAll(pids: readonly number[], scope: string): Promise<readonly number[]> {
    let waiting = pids;
    for (let look = 0; look < SETTLE_LOOKS && waiting.length > 0; look += 1) {
      const outside: number[] = [];
      for (const pid of waiting) if ((await this.#standsIn(pid, scope)) === 'other') outside.push(pid);
      waiting = outside;
      if (waiting.length > 0) await this.ports.pause(SETTLE_MS);
    }
    return waiting;
  }
}

/** One stray ferret as the doctor and the daemon log say it. */
export interface StrayPane {
  readonly ferret: string;
  readonly reason: string;
}

/**
 * The ferrets whose pane could not be put back, kept in memory for the doctor row and cleared when a later start of the same
 * ferret is in its scope. It is never a reason to kill or restart anything.
 */
export class StrayPanes {
  readonly #by = new Map<string, string>();
  readonly #outside = new Map<string, readonly NamedProcess[]>();

  note(ferret: string, reason: string): void {
    this.#by.set(ferret, reason);
  }

  clear(ferret: string): void {
    this.#by.delete(ferret);
  }

  list(): readonly StrayPane[] {
    return [...this.#by.entries()].map(([ferret, reason]) => ({ ferret, reason }));
  }

  /** Programs that stayed outside although their pane went back. A restart ends those that hang on the pane, not one that detached itself (`setsid`): only their own end clears them. */
  noteOutside(ferret: string, programs: readonly NamedProcess[]): void {
    this.#outside.set(ferret, [...(this.#outside.get(ferret) ?? []), ...programs]);
  }

  /** How many of them still run, per ferret `mayRead` allows; the ended ones are forgotten. */
  async outside(
    startOf: (pid: number) => Promise<string | undefined>,
    mayRead: (ferret: string) => boolean = () => true,
  ): Promise<readonly { readonly ferret: string; readonly programs: number }[]> {
    const said: { ferret: string; programs: number }[] = [];
    for (const [ferret, programs] of [...this.#outside.entries()]) {
      if (!mayRead(ferret)) continue;
      const ended = new Set<NamedProcess>();
      for (const each of programs) if ((await startOf(each.pid)) !== each.start) ended.add(each);
      // Read again: a look that ended meanwhile may have added some.
      const live = (this.#outside.get(ferret) ?? []).filter(each => !ended.has(each));
      if (live.length === 0) this.#outside.delete(ferret);
      else {
        this.#outside.set(ferret, live);
        said.push({ ferret, programs: live.length });
      }
    }
    return said;
  }
}

/** The stray panes of the ferrets that run: a ferret that stopped says nothing, because only a later start clears a stray. */
export async function runningStrays(
  strays: readonly StrayPane[],
  runs: (ferret: string) => Promise<boolean>,
): Promise<readonly StrayPane[]> {
  const kept: StrayPane[] = [];
  for (const each of strays) if (await runs(each.ferret)) kept.push(each);
  return kept;
}

/** The doctor's words about the stray panes, in the shape of the `tmux-scope` row; `undefined` when there are none. */
export function strayPaneFinding(
  strays: readonly StrayPane[],
  nameOf: (ferret: string) => string,
):
  | { readonly state: 'warn'; readonly detail: string; readonly fix: string; readonly requirement: 'capability' }
  | undefined {
  if (strays.length === 0) return undefined;
  const names = strays.map(each => nameOf(each.ferret)).join(', ');
  return {
    state: 'warn',
    detail: `tmux moved the pane of ${names} out of its group and it could not be put back: that ferret runs without its memory limit, CPU share and own kill (${strays[0]?.reason ?? ''})`,
    fix: 'stop and start that ferret; nothing was killed or restarted for you',
    requirement: 'capability',
  };
}

/** What Ferret limits and `fy daemon status` say of programs that run outside their ferret's limit. */
export function outsideSentence(name: string, programs: number): string {
  return programs === 1
    ? `1 program of ${name} runs outside its memory limit. Restart that ferret; if it runs on by itself, it stays named here.`
    : `${String(programs)} programs of ${name} run outside their memory limit. Restart that ferret; those that run on by themselves stay named here.`;
}

/** The words that go with a stray pane: the daemon log carries them once; the doctor names the ferret. */
export function strayPaneSentence(name: string, reason: string): string {
  return `ferret ${name} runs without its memory limit (tmux moved its pane out of its group and it could not be put back: ${reason}); restart it`;
}

/** What a start asks of the look: told the ferret, the pane's pid and the wrapped argv, it resolves to the new scope when it moved the pane. */
export type GuardPane = (ferret: string, pid: number, command: readonly string[]) => Promise<string | undefined>;

/**
 * Called by a start AFTER the pane exists: the start does not wait for the looks (the last is some twelve seconds later), and a pane
 * that was moved has a NEW scope that a stop must read, so it is handed to `record`. Never throws, never refuses a start.
 */
export function followPane(
  guard: GuardPane | undefined,
  ferret: string,
  pid: number | undefined,
  command: readonly string[],
  record: (scope: string) => Promise<void>,
): void {
  if (guard === undefined || pid === undefined) return;
  void guard(ferret, pid, command)
    .then(scope => (scope === undefined ? undefined : record(scope)))
    .catch(() => undefined);
}
