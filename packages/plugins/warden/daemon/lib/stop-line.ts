/**
 * The line of parents above a stop, read from the fleet: who can be asked, who is passed over and why, where the line ends.
 * Pure: the fleet arrives through the argument (the lead of a stuck ferret is `lead.ts`'s; this one asks about EVERY parent).
 */
import type { StopParentState } from '../../contract/stops.ts';
import type { StopPoint } from '../../contract/stops-state.ts';
import type { ParentLine, ParentLook } from './stop-points.ts';
import { isTerminalStatus, type WardenSessionView } from './types.ts';

/** More generations than a real lineage has: a loop in the records ends here, never spins. */
const MAX_GENERATIONS = 16;

/** A ferret's name for a person: its callsign, else its bare id. */
export const ferretNameOf = (view: WardenSessionView): string => (view.config.teammate || view.config.id).slice(0, 80);

/** What a ferret is, to the ladder: only a `ready` one is asked. */
export function parentStateOf(view: WardenSessionView, inThisStop: ReadonlySet<string>): StopParentState {
  if (inThisStop.has(view.config.id)) return 'in-this-stop';
  const { status } = view.state;
  if (isTerminalStatus(status)) return status === 'stopped' || status === 'kill_failed' ? 'stopped' : 'ended';
  if (status === 'login_ended') return 'ended';
  if (view.config.credentialRevoked === true) return 'stopped';
  if (status === 'rate_limited') return 'at-its-limit';
  if (
    status === 'awaiting_question' ||
    status === 'awaiting_user' ||
    status === 'waiting' ||
    view.state.turnState === 'needs-input' ||
    view.state.waiting !== undefined
  )
    return 'waiting-for-an-answer';
  return 'ready';
}

/**
 * The line above a point: the lead the plugin named, else the parent of the stop's first ferret, then that parent's parent, and so on.
 * A person driving a ferret (an interactive session) is the LAST of the line: it is asked like the others, and the owner's item comes after it. A record that is no longer held is a parent that
 * is `ended`, and nothing above it is knowable. `undefined`: the stop's first ferret is not in the records, so its parent cannot be read.
 */
export function parentLine(point: StopPoint, fleet: ReadonlyMap<string, WardenSessionView>): ParentLine | undefined {
  const inThisStop = new Set(point.stop.ferrets.map(each => each.id as string));
  let current: string | undefined = point.stop.lead;
  if (current === undefined) {
    const first = point.stop.ferrets[0];
    if (first === undefined) return { parents: [], endsAtPerson: false };
    const view = fleet.get(first.id);
    if (view === undefined) return undefined;
    current = view.config.parent;
  }
  const parents: ParentLook[] = [];
  const seen = new Set<string>();
  for (let generation = 0; generation < MAX_GENERATIONS; generation += 1) {
    if (current === undefined || seen.has(current)) return { parents, endsAtPerson: false };
    seen.add(current);
    const view = fleet.get(current);
    if (view === undefined) {
      parents.push({ id: current, name: current, state: 'ended' });
      return { parents, endsAtPerson: false };
    }
    const person = view.config.mode === 'interactive';
    parents.push({
      id: current,
      name: ferretNameOf(view),
      state: parentStateOf(view, inThisStop),
      ...(person ? { person: true as const } : {}),
    });
    // A person driving a ferret is the LAST one asked (it decides, or asks the person ONCE): only after it does the owner get the item.
    if (person) return { parents, endsAtPerson: true };
    current = view.config.parent;
  }
  return { parents, endsAtPerson: false };
}

/** Whether `above` is an ancestor of `ferret` in the records (a ferret may answer for one it leads, however far below). */
export function isAncestorOf(above: string, ferret: string, fleet: ReadonlyMap<string, WardenSessionView>): boolean {
  const seen = new Set<string>([ferret]);
  let current = fleet.get(ferret)?.config.parent;
  for (let generation = 0; generation < MAX_GENERATIONS; generation += 1) {
    if (current === undefined || seen.has(current)) return false;
    if (current === above) return true;
    seen.add(current);
    current = fleet.get(current)?.config.parent;
  }
  return false;
}

/** What the stop's ferrets are now: all stopped (or on an ended login), all running, or neither; none named is neither. */
export function ferretsNow(
  point: StopPoint,
  fleet: ReadonlyMap<string, WardenSessionView>,
): 'stopped' | 'running' | 'mixed' {
  if (point.stop.ferrets.length === 0) return 'mixed';
  const states = point.stop.ferrets.map(each => {
    const view = fleet.get(each.id);
    if (view === undefined) return 'unknown' as const;
    // A ferret that is still starting is neither: a resume that is slow to start and then fails has not "gone on".
    if (view.state.status === 'starting') return 'unknown' as const;
    // A ferret that stands still on a usage limit is not running either: it is SEEN so, and the limit's end is its going on again.
    return isTerminalStatus(view.state.status) ||
      view.state.status === 'login_ended' ||
      view.state.status === 'rate_limited'
      ? ('stopped' as const)
      : ('running' as const);
  });
  if (states.every(state => state === 'stopped')) return 'stopped';
  if (states.every(state => state === 'running')) return 'running';
  return 'mixed';
}
