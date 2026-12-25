/**
 * What can NEVER be ended, whoever asks and whatever a pass says. Everything is proved by what a process IS (its program file,
 * its cgroup, its parent chain, the login record), never by its short name: a program called `systemd` that is not the user's
 * service manager is an ordinary program, and the manager under another name is still the manager.
 *
 * The groups, each with the reason a refusal names:
 * - `init`: process 1 and below; `not-yours`: a process of another user (nothing here may use `sudo`); `unreadable`: a process
 *   of ours whose program file cannot be read, because nothing can then prove what it is (the person's own SSH login is one: the
 *   kernel will not tell its program file). The shell under it is readable and stays endable one by one.
 * - `daemon`: this daemon (by number AND start), and any Ferretry daemon of another version, preview, home or install (a Nix
 *   wrapper runs `.fyd-wrapped`; a plain install `fyd`): by PROGRAM FILE, and by UNIT (`fyd.service`, `fy5.service`,
 *   `fyd_tails.slice` and what runs in it) only outside a ferret's own slice and scope (the slice and scope shapes are where a ferret's own work and
 *   whatever it left behind live: matching on the product name there would refuse everything that could be cleaned up).
 * - `user-manager`: the user's service manager (the main process of `user@<uid>.service`, and what lives in its own scope).
 *   Ending it ends every ferret on the computer.
 * - `login-session`: each login session's leader, and everything in the user manager's `session.slice` (the session bus, the
 *   desktop shell: what a login cannot live without). A program run IN a session scope is the person's own and is listed one by
 *   one; only the leader is never.
 * - `tmux`: any tmux program; `tmux-group`: every other process whose group is a tmux program's own (outside ferret slices).
 *   The person's own tmux started inside an SSH login puts that whole login's group here: safe, but the words on a card must
 *   say "runs in the same group as tmux", never "this is tmux".
 * - `shared-service`: shared Chrome and its worker, the speech worker, the real tunnel (a tunnel a ferret left in its own
 *   slice stops at that border and is endable).
 * - `ancestor`: every parent of the above up to but not including 1. A left-over CHILD of one of them is endable; its parent
 *   never is.
 *
 * A test daemon (`fyd`) that a ferret left behind is a Ferretry daemon too, so it is never ended this way either. A daemon started
 * as `bun x.ts` (a development build) shows as `bun`, not `fyd`: only its own number and start, and its unit, protect it.
 *
 * Judged on a fresh table when asked AND again right before each signal; a number the table does not hold, or holds with another
 * start, is read again and never counted free.
 */
import {
  AGENT_SCOPE_PREFIX,
  BROWSER_SLICE,
  FLEET_SLICE,
  isAgentScope,
  sessionOfSlice,
  VOICE_SLICE,
} from '../cgroups/scope.ts';
import { productName } from '../cgroups/product.ts';
import { cgroupSteps, programOf, type ProcFacts, type ProcTable } from './proc-facts.ts';

const NEVER_REASONS = [
  'init',
  'not-yours',
  'unreadable',
  'daemon',
  'user-manager',
  'login-session',
  'tmux',
  'tmux-group',
  'shared-service',
  'ancestor',
] as const;
export type NeverReason = (typeof NEVER_REASONS)[number];

export interface NeverContext {
  /** The user this daemon runs as: a process of any other user is never ours to end. */
  readonly selfUid: number | undefined;
  /** This daemon and every parent of it, by number and start. */
  readonly self: readonly { readonly pid: number; readonly start: string }[];
  /**
   * Login session leaders from the login manager's own records. UNDEFINED when they cannot be read, never an empty list (an
   * empty list is taken as unread too, so the fallback that finds leaders from the groups stays on).
   */
  readonly sessionLeaders?: readonly number[];
}

/** The product's own unit-name stems: `ferretry`, `ferretry_…`, the binary name (`fy`, `fy5`) and the daemon's (`fyd`, `fyd_tails`). */
const UNIT_STEM = new RegExp(
  `^(?:${escapeRegex(productName)}|${escapeRegex(productName.replaceAll('-', '_'))}|fyd?)(?:[._@\\d-]|$)`,
  'u',
);
const DAEMON_PROGRAM = /^fyd(?:[._-].*)?$/u;
const TUNNEL_PROGRAM = /^cloudflared$/u;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

/** The shapes where a ferret's own work lives: its slice, and a managed agent scope. Never read as a unit of the product. */
function inFerretShape(step: string): boolean {
  return sessionOfSlice(step) !== undefined || isAgentScope(step) || step.startsWith(AGENT_SCOPE_PREFIX);
}

function isDaemonByUnit(steps: readonly string[]): boolean {
  return steps.some(
    step =>
      !inFerretShape(step) &&
      step !== FLEET_SLICE &&
      step !== BROWSER_SLICE &&
      step !== VOICE_SLICE &&
      /\.(?:service|scope|slice)$/u.test(step) &&
      UNIT_STEM.test(step),
  );
}

function isUserManager(steps: readonly string[]): boolean {
  const index = steps.findIndex(step => /^user@\d+\.service$/u.test(step));
  // The manager itself sits in `init.scope` of its own service; its jobs sit in `app.slice` and the like.
  return index >= 0 && steps[index + 1] === 'init.scope';
}

/** Everything the user's service manager puts in `session.slice`: the session bus and the desktop. */
function inSessionSlice(steps: readonly string[]): boolean {
  const index = steps.findIndex(step => /^user@\d+\.service$/u.test(step));
  return index >= 0 && steps[index + 1] === 'session.slice';
}

function sessionScope(steps: readonly string[]): string | undefined {
  return steps.find(step => /^session-[A-Za-z0-9]+\.scope$/u.test(step));
}

/** The first reason a single process is protected by what it is, without looking at its relatives. */
function rootReason(facts: ProcFacts, context: NeverContext, groupsExist: boolean): NeverReason | undefined {
  if (facts.pid <= 1) return 'init';
  if (context.selfUid === undefined || facts.uid === undefined || facts.uid !== context.selfUid) return 'not-yours';
  if (context.self.some(own => own.pid === facts.pid && own.start === facts.start)) return 'daemon';
  const program = programOf(facts.exe);
  const steps = cgroupSteps(facts.cgroup);
  if (program !== undefined && DAEMON_PROGRAM.test(program)) return 'daemon';
  if (isDaemonByUnit(steps)) return 'daemon';
  if (isUserManager(steps)) return 'user-manager';
  if (inSessionSlice(steps)) return 'login-session';
  if (program === undefined) return 'unreadable';
  // On a computer that has groups, a process of ours whose group cannot be read cannot be judged by any group rule.
  if (groupsExist && facts.cgroup === undefined) return 'unreadable';
  if (program === 'tmux') return 'tmux';
  if (steps.some(step => step === BROWSER_SLICE || step === VOICE_SLICE)) return 'shared-service';
  if (TUNNEL_PROGRAM.test(program) && !steps.some(inFerretShape)) return 'shared-service';
  return undefined;
}

/** The leader of a session scope: the member whose parent is not in the same scope (or the login manager's named leader). */
function sessionLeadersOf(table: ProcTable, context: NeverContext): ReadonlySet<number> {
  // An empty list is "none could be read", never "there are none": the fallback below stays on.
  const given = context.sessionLeaders;
  const leaders = new Set<number>(given ?? []);
  if (given !== undefined && given.length > 0) return leaders;
  for (const facts of table.values()) {
    if (sessionScope(cgroupSteps(facts.cgroup)) === undefined) continue;
    const parent = table.get(facts.ppid);
    if (parent === undefined || parent.cgroup !== facts.cgroup) leaders.add(facts.pid);
  }
  return leaders;
}

/**
 * Every protected process in the table with the reason, ancestors included. {@link neverVerdictOf} reads a listed process's
 * verdict from it, comparing the start. Pure and total over any table.
 */
export function neverSet(table: ProcTable, context: NeverContext): ReadonlyMap<number, NeverReason> {
  const set = new Map<number, NeverReason>();
  const roots = new Map<number, NeverReason>();
  const groupsExist = [...table.values()].some(facts => facts.cgroup !== undefined);
  const leaders = sessionLeadersOf(table, context);
  const tmuxGroups = new Set<string>();
  for (const facts of table.values()) {
    const reason = rootReason(facts, context, groupsExist);
    if (reason !== undefined && reason !== 'init' && reason !== 'not-yours') roots.set(facts.pid, reason);
    if (
      reason === 'tmux' &&
      facts.cgroup !== undefined &&
      ferretOfShape(facts.cgroup) === false &&
      facts.uid === context.selfUid
    )
      tmuxGroups.add(facts.cgroup);
    if (leaders.has(facts.pid) && facts.uid === context.selfUid) roots.set(facts.pid, 'login-session');
  }
  // A cloudflared inside a ferret's own slice is an ordinary program, EXCEPT while a Ferretry daemon is among its parents: a daemon a
  // ferret started by hand has its real tunnel in that same slice, and the tunnel is never ended whatever became of the ferret.
  for (const facts of table.values()) {
    if (facts.uid !== context.selfUid || roots.has(facts.pid) || programOf(facts.exe) !== 'cloudflared') continue;
    let parent = table.get(facts.ppid);
    for (
      let steps = 0;
      parent !== undefined && parent.pid > 1 && steps < 64;
      steps += 1, parent = table.get(parent.ppid)
    )
      if (roots.get(parent.pid) === 'daemon') {
        roots.set(facts.pid, 'shared-service');
        break;
      }
  }
  // A tmux program's own group: everything in it goes with it (outside a ferret's slice, where a pane's tmux client lives).
  for (const facts of table.values())
    if (facts.cgroup !== undefined && tmuxGroups.has(facts.cgroup) && !roots.has(facts.pid))
      roots.set(facts.pid, 'tmux-group');
  for (const [pid, reason] of roots) {
    set.set(pid, reason);
    // Every parent up to but not including 1, once.
    for (let parent = table.get(pid)?.ppid; parent !== undefined && parent > 1 && !set.has(parent); ) {
      set.set(parent, 'ancestor');
      parent = table.get(parent)?.ppid;
    }
  }
  return set;
}

function ferretOfShape(cgroup: string): boolean {
  return cgroupSteps(cgroup).some(inFerretShape);
}

/** What the never-list says of one listed process: free, never (with the reason), or not answerable from this table. */
export type NeverVerdict =
  | { readonly kind: 'free' }
  | { readonly kind: 'never'; readonly reason: NeverReason }
  | { readonly kind: 'reread' };

/**
 * Whether ONE listed process (the number AND start the card named) may be ended, against a table read just now. FAILS CLOSED:
 * a number the table does not hold, or holds with ANOTHER start, is `reread` (the caller reads it again; still missing means
 * gone, a different start means changed) and is never `free`. Only the same incarnation that no rule protects is `free`.
 */
export function neverVerdictOf(
  listed: { readonly pid: number; readonly start: string },
  table: ProcTable,
  set: ReadonlyMap<number, NeverReason>,
  context: NeverContext,
): NeverVerdict {
  const facts = table.get(listed.pid);
  if (facts === undefined || facts.start !== listed.start) return { kind: 'reread' };
  const early: NeverReason | undefined =
    facts.pid <= 1 ? 'init' : context.selfUid === undefined || facts.uid !== context.selfUid ? 'not-yours' : undefined;
  const reason = early ?? set.get(facts.pid);
  return reason === undefined ? { kind: 'free' } : { kind: 'never', reason };
}
