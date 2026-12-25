/**
 * WHOSE a process is, read from its cgroup, the process table and the registry, never guessed:
 *
 * - in ANOTHER ferret's own slice, that ferret running → `ferret`;
 * - in a ferret's slice, that ferret ENDED (the registry says so: stopped for at least ten minutes by the state's own moment, not
 *   waiting to come back) AND no live pane of it → `left-over`. A ferret stopped a shorter while (a restart, a move, a crash the
 *   Warden brings back) is `unclear`: the start line, the Warden's revive and a money hold are not read here, only the ten minutes;
 * - in a RUNNING ferret's slice: the process directly under a tmux that stands OUTSIDE that slice, in the harness scope, IS the ferret's
 *   own pane (`ends-ferret`); a process in one of its terminal or job scopes is a program of that ferret; EVERYTHING else in its slice,
 *   its harness scope included (a launcher's child, a helper), cannot be placed and is `unplaced`: refused at the ask, never signalled;
 * - in the CALLER's own slice → `own-group` (not outside: refused);
 * - in no ferret slice but a group is readable → `person` (the person's own);
 * - anything else → `unclear`, which counts as the person's everywhere: an answer that cannot be proved never reaches a
 *   ferret's or a pass's. That is: no group, the shared slices, a ferret the registry does not know (its id stays on the row), a ferret
 *   without a slice (it stands in a `tmux-spawn-….scope`), a ferret stopped less than ten minutes ago, and an "ended" ferret that has
 *   a LIVE PANE (the registry can be wrong when two daemons share slice names: a harness scope with tmux above it is alive).
 *
 * Step 1 (the small `pkill`) answers "whose" in `sh` from the same slice rule, one whole path step compared, so ferret `a1` is
 * never `a10`; a test runs one table of cases through both.
 */
import type { EndMeans, EndWhose } from '../../../contract/index.ts';
import {
  BROWSER_SLICE,
  FLEET_SLICE,
  isHarnessScope,
  isTerminalScope,
  sessionOfSlice,
  VOICE_SLICE,
} from '../cgroups/scope.ts';
import { isTmuxServerScope } from '../cgroups/tmux-server.ts';
import { cgroupSteps, type ProcFacts, type ProcTable, programOf } from './proc-facts.ts';

export type FerretState = 'running' | 'ended';

/**
 * The state a ferret's id has, from Ferrets' own read by id (`FerretsPort.get`, which also finds an ARCHIVED ferret from disk,
 * where an archived one is `stopped`, and the lineage index's `purgeDone` for one whose files are gone). A ferret that is no
 * longer in the live list is still `ended` here, else the oldest leftovers would stay `unclear` for ever. Only an id nothing
 * has ever heard of is undefined.
 */
export function ferretStateOf(
  summary:
    | {
        readonly state: 'starting' | 'working' | 'idle' | 'stopped';
        /** When the state last changed (the registry's own moment). */
        readonly stateAt?: string | undefined;
        readonly cause?: { readonly kind: string } | undefined;
        /** A declared wait (`signal waiting`): the ferret is parked and comes back. */
        readonly waiting?: unknown;
        readonly quota?: { readonly atLimit?: boolean | undefined } | undefined;
      }
    | undefined,
  purged: boolean | undefined,
  /** The wall clock now, in epoch milliseconds. */
  nowMs: number,
): FerretState | undefined {
  if (summary === undefined) return purged === true ? 'ended' : undefined;
  if (summary.state !== 'stopped') return 'running';
  // Stopped is "ended" only after ten minutes by the state's own moment: a restart, a move or a crash the Warden brings back is
  // stopped for a while. An unreadable moment, or one in the future, is not old enough.
  const since = summary.stateAt === undefined ? Number.NaN : Date.parse(summary.stateAt);
  if (!(nowMs - since >= LEFT_OVER_AFTER_MS)) return undefined;
  // A ferret that waits to come back by itself (its login ended and waits for a sign-in, it declared a wait, or it is at its quota
  // limit) has leftovers that are not "left over" yet, so a pass never reaches them (unclear). Any other stopped ferret counts as
  // ended; one that a hook starts again later counts as ended until then.
  // The limit counts only while the end was nobody's choice: `quota.atLimit` stays on the record after a stop, so a ferret stopped by
  // hand or finished would else be unclear for ever.
  const comesBack =
    LOGIN_WAIT_CAUSES.has(summary.cause?.kind ?? '') ||
    summary.waiting !== undefined ||
    (summary.quota?.atLimit === true && !CHOSEN_END_CAUSES.has(summary.cause?.kind ?? ''));
  return comesBack ? undefined : 'ended';
}

/** How long a ferret has been stopped before what it left behind counts as left over. */
const LEFT_OVER_AFTER_MS = 10 * 60_000;

/** End causes that were somebody's choice (a stop, a finish): a limit on the record does not mean the ferret waits for its reset. */
const CHOSEN_END_CAUSES: ReadonlySet<string> = new Set(['stopped', 'completed', 'clean_exit']);

/** End causes of a ferret that waits to come back: its login ended. The summary says no more than that in one read. */
const LOGIN_WAIT_CAUSES: ReadonlySet<string> = new Set(['login_ended']);

/**
 * What the daemon knows that a process's files cannot say. Asked AGAIN for each row (Ferrets' `get` can wait); a read that fails
 * THROWS and the row is left `unproved`.
 */
export interface WhoseContext {
  /** The registry's word on a ferret id ({@link ferretStateOf}); undefined when nothing knows it (so the process is `unclear`). */
  stateOf(ferret: string): Promise<FerretState | undefined>;
  /**
   * Whether a request of this ferret stands in the start line (a waiting start, a restart, a hold), when Ferrets can say. A ferret
   * stopped for ten minutes is only left over when this says no: yes, a failed read and "no answer" are all unclear. Absent = only the
   * ten minutes count. (A Warden's revive later than ten minutes is not read anywhere.)
   */
  holdsStart?(ferret: string): Promise<boolean | undefined>;
  /**
   * The cgroup the daemon itself stands in (a terminal server started by the daemon and not yet moved is in it). `undefined` = unknown;
   * a read that fails THROWS and the row is left `unproved`.
   */
  daemonGroup?(): Promise<string | undefined>;
  /** The number of the terminal a process belongs to, when the registry can say (only for the card's words; a role is never read from it). */
  terminalOf?(ferret: string, pid: number, start: string): Promise<number | undefined>;
}

export type Whose =
  | { readonly kind: 'own-group' }
  | {
      readonly kind: 'process';
      readonly whose: EndWhose;
      readonly means: EndMeans;
      readonly ferret?: string;
      readonly terminal?: number;
    }
  /** In a RUNNING ferret's slice, but nothing can place it: refused at the ask, left `unproved` at the press. */
  | { readonly kind: 'unplaced'; readonly ferret?: string };

const UNCLEAR: Whose = { kind: 'process', whose: 'unclear', means: 'unclear' };

/** The ferret whose own slice is one step of this path, or undefined (one whole step is compared, never a prefix). */
export function ferretOfCgroup(cgroup: string | undefined): string | undefined {
  for (const step of cgroupSteps(cgroup)) {
    const ferret = sessionOfSlice(step);
    if (ferret !== undefined) return ferret;
  }
  return undefined;
}

/** A path that runs through one of the shared fleet slices (the umbrella, Chrome's or the speech worker's). */
function inSharedSlice(cgroup: string | undefined): boolean {
  return cgroupSteps(cgroup).some(step => step === FLEET_SLICE || step === BROWSER_SLICE || step === VOICE_SLICE);
}

/** A ferret's harness scope (its launch), not a terminal's or a job's (`-t<8 hex>`). */
function inHarnessScope(cgroup: string | undefined): boolean {
  return cgroupSteps(cgroup).some(isHarnessScope);
}

const livePanes = new WeakMap<ProcTable, ReadonlySet<string>>();

/** The ferrets that have a LIVE PANE in this table: a process in a harness scope with a tmux program above it. */
export function ferretsWithLivePane(table: ProcTable): ReadonlySet<string> {
  const known = livePanes.get(table);
  if (known !== undefined) return known;
  const found = new Set<string>();
  for (const facts of table.values()) {
    const ferret = ferretOfCgroup(facts.cgroup);
    if (ferret === undefined || found.has(ferret) || !inHarnessScope(facts.cgroup)) continue;
    const seen = new Set<number>([facts.pid]);
    for (
      let parent = table.get(facts.ppid);
      parent !== undefined && !seen.has(parent.pid) && parent.pid > 1;
      parent = table.get(parent.ppid)
    ) {
      seen.add(parent.pid);
      // Only a tmux that stands OUTSIDE this ferret's own slice is a live pane's: a tmux the ferret started itself (`tmux new -d`,
      // a test's server) stays in its slice and says nothing about whether the ferret is alive. The daemon's tmux stands outside.
      if (programOf(parent.exe) === 'tmux' && ferretOfCgroup(parent.cgroup) !== ferret) {
        found.add(ferret);
        break;
      }
    }
  }
  livePanes.set(table, found);
  return found;
}

/** The browsers that start their children in a scope of their own, by the program file (never a short name). */
const BROWSER_PROGRAMS: ReadonlySet<string> = new Set(['chrome', 'chromium', 'google-chrome', 'msedge', 'brave']);

/**
 * A browser's MAIN process stands in an `app-….scope` of its own, outside any ferret's slice, while every child it started stands in
 * the slice of the ferret that asked for it (a test browser a ferret opened). When the main process IS a browser (by its program
 * file), has at least one child and ALL of its children stand in ONE ferret's slice, it is that ferret's. A main process with no child, or with a child anywhere else, is
 * nobody's here: it stays the person's. The shared browser's main process never reaches this (its children are in the shared slice, so
 * it is a protected parent: `ancestor`).
 */
function ferretOfAppMain(facts: ProcFacts, table: ProcTable): string | undefined {
  // Only a BROWSER makes this move; a person's terminal or editor in an app scope that started something for a ferret stays the person's.
  const program = programOf(facts.exe);
  if (program === undefined || !BROWSER_PROGRAMS.has(program)) return undefined;
  if (!cgroupSteps(facts.cgroup).some(step => /^app-.*\.scope$/u.test(step))) return undefined;
  let owner: string | undefined;
  for (const child of table.values()) {
    if (child.ppid !== facts.pid) continue;
    const of = ferretOfCgroup(child.cgroup);
    if (of === undefined || (owner !== undefined && owner !== of)) return undefined;
    owner = of;
  }
  return owner;
}

/**
 * Whether a tmux server of FERRETRY'S OWN stands above this process (its chain of parents reaches it): a tmux program in the scope the
 * daemon moves its terminal server into, or in the daemon's own group. `unread` = a tmux program above it whose place cannot be read:
 * that is never "somebody else's". A person's own tmux (another server, another group) is `undefined`.
 */
async function ferretryTmuxAbove(
  facts: ProcFacts,
  table: ProcTable,
  context: WhoseContext,
): Promise<'ours' | 'unread' | undefined> {
  const seen = new Set<number>([facts.pid]);
  let daemonGroup: string | undefined;
  let asked = false;
  for (
    let parent = table.get(facts.ppid);
    parent !== undefined && !seen.has(parent.pid) && parent.pid > 1;
    parent = table.get(parent.ppid)
  ) {
    seen.add(parent.pid);
    if (programOf(parent.exe) !== 'tmux') continue;
    if (parent.cgroup === undefined) return 'unread';
    if (cgroupSteps(parent.cgroup).some(isTmuxServerScope)) return 'ours';
    if (!asked) {
      daemonGroup = await context.daemonGroup?.();
      asked = true;
    }
    if (daemonGroup !== undefined && parent.cgroup === daemonGroup) return 'ours';
  }
  return undefined;
}

export async function whoseOf(
  facts: ProcFacts,
  caller: string,
  context: WhoseContext,
  table: ProcTable,
): Promise<Whose> {
  if (facts.cgroup === undefined) return UNCLEAR;
  const steps = cgroupSteps(facts.cgroup);
  // tmux can pull a ferret's pane out of its slice into a `tmux-spawn-*.scope` (and with limits off EVERY ferret stands there): a
  // process outside every ferret's slice, not in a terminal or job scope, whose parents reach a tmux server of Ferretry's own is a
  // ferret's (or its harness's child) that cannot be placed. It is refused, never a card row, and at the press it is left unproved.
  if (
    ferretOfCgroup(facts.cgroup) === undefined &&
    !steps.some(isTerminalScope) &&
    (await ferretryTmuxAbove(facts, table, context)) !== undefined
  )
    return { kind: 'unplaced' };
  // A ferret started without its own slice stands in a tmux spawn scope: whose it is cannot be read from the group.
  if (steps.some(step => /^tmux-spawn-.*\.scope$/u.test(step))) return UNCLEAR;
  const ferret = ferretOfCgroup(facts.cgroup) ?? ferretOfAppMain(facts, table);
  if (ferret === undefined) {
    // Shared slices belong to nobody in particular; a group with no ferret in it is the person's own.
    return inSharedSlice(facts.cgroup) ? UNCLEAR : { kind: 'process', whose: 'person', means: 'own' };
  }
  if (ferret === caller) return { kind: 'own-group' };
  let state = await context.stateOf(ferret);
  if (state === 'ended' && context.holdsStart !== undefined) {
    const holds = await context.holdsStart(ferret).catch(() => undefined);
    if (holds !== false) state = undefined;
  }
  // ALIVE = this registry says running, OR a live pane of that ferret stands in the table, whoever knows it: another daemon's ferrets
  // (every 4.x ferret beside a 5.0 daemon share slice names), one stopped a moment ago, one that waits, one wrongly "ended". A ferret that
  // is alive is never ended by guesswork: its harness scope can only yield its own pane, and only when THIS registry calls it running.
  const alive = state === 'running' || ferretsWithLivePane(table).has(ferret);
  if (!alive) {
    // Nobody knows it, or it stopped a moment ago: the person's until proved otherwise, and the row keeps the ferret's id.
    return state === 'ended'
      ? { kind: 'process', whose: 'left-over', means: 'left-over', ferret }
      : { kind: 'process', whose: 'unclear', means: 'unclear', ferret };
  }
  if (steps.some(isHarnessScope)) {
    // In the HARNESS scope only the pane itself can be named: the process directly under a tmux that stands outside the ferret's slice.
    // A launcher that does not exec (a shell script, an npm wrapper) leaves the real harness as that pane's CHILD, which would read as
    // "a program of the ferret" and be sent a plain TERM, so every other process of the scope is unplaced.
    const parent = table.get(facts.ppid);
    const pane =
      state === 'running' &&
      parent !== undefined &&
      programOf(parent.exe) === 'tmux' &&
      ferretOfCgroup(parent.cgroup) !== ferret;
    return pane ? { kind: 'process', whose: 'ferret', means: 'ends-ferret', ferret } : { kind: 'unplaced', ferret };
  }
  // Single programs are named only from the ferret's terminal and job scopes; anything else of a ferret this registry calls running
  // cannot be placed. Another registry's ferret keeps an unclear row with its id (the person's to judge on the card).
  if (!steps.some(isTerminalScope))
    return state === 'running'
      ? { kind: 'unplaced', ferret }
      : { kind: 'process', whose: 'unclear', means: 'unclear', ferret };
  if (state !== 'running') return { kind: 'process', whose: 'unclear', means: 'unclear', ferret };
  const terminal = await context.terminalOf?.(ferret, facts.pid, facts.start);
  return {
    kind: 'process',
    whose: 'ferret',
    means: 'ferret-terminal',
    ferret,
    ...(terminal === undefined ? {} : { terminal }),
  };
}
