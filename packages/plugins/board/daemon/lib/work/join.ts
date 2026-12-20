/** W4: preview a shaped intent against the whole work graph. Pure; nothing here writes, starts or stops work. */
import type { TaskId } from '../../../contract/index.ts';
import type {
  WorkJoinImpact,
  WorkJoinInvalidation,
  WorkJoinReplacement,
  WorkJoinTrainMove,
  WorkJoinWait,
} from '../../../contract/work-join.ts';
import type { WorkUnit } from '../../../contract/work-units.ts';
import { claimsClash } from '../board/clash-queue.ts';
import { deriveUnits, type UnitTask } from './units.ts';
import { wouldCycleOver } from './graph.ts';

export interface JoinTask extends UnitTask {
  /** Derived from the stored triage/discovery/spec facts, never from the read request. */
  readonly shaped: boolean;
  readonly running: boolean;
}

/** An explicit replacement proposal, not a semantic guess based on overlapping files. */
type JoinReplacement = WorkJoinReplacement;

/** W3 owns train composition. The caller supplies its pure projection over each graph snapshot. */
export interface JoinTrains {
  positions(
    tasks: readonly JoinTask[],
    units: readonly WorkUnit[],
    replaces: readonly WorkJoinInvalidation[],
  ): ReadonlyMap<string, string>;
}

export interface JoinInput {
  readonly intent: TaskId;
  /** The intent and the work steps it shaped, including its descendants. */
  readonly members: readonly TaskId[];
  readonly tasks: readonly JoinTask[];
  readonly replaces: readonly JoinReplacement[];
}

const emptyImpact = (intent: TaskId): WorkJoinImpact => ({
  intent,
  refused: [],
  units: [],
  invalidations: [],
  waits: [],
  clashes: [],
  trains: [],
  approval: 'lead',
});

const trainMoves = (before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): WorkJoinTrainMove[] =>
  [...new Set([...before.keys(), ...after.keys()])].sort().flatMap(unit => {
    const from = before.get(unit) ?? null;
    const to = after.get(unit) ?? null;
    return from === to ? [] : [{ unit, before: from, after: to }];
  });

export function joinIntent(input: JoinInput, trains: JoinTrains): WorkJoinImpact {
  const result = emptyImpact(input.intent);
  const members = new Set([input.intent, ...input.members]);
  const ordered = [...input.tasks].sort((a, b) => a.id.localeCompare(b.id));
  const refused = [...members].sort().flatMap((task): WorkJoinImpact['refused'] => {
    const found = ordered.find(candidate => candidate.id === task);
    return found === undefined
      ? [{ task, reason: 'missing' as const }]
      : !found.shaped
        ? [{ task, reason: 'unshaped' as const }]
        : [];
  });
  if (refused.length > 0) return { ...result, refused };

  // Shaping gates incoming work. W2 still owns eligibility for tasks already in the graph.
  const old = ordered.filter(task => !members.has(task.id));
  const beforeUnits = deriveUnits(old);
  const open = new Set(beforeUnits.flatMap(unit => unit.tasks));
  const incoming = ordered.filter(task => members.has(task.id));
  // Only a live victim and a member of this intent can be in a replacement. A spec replacement also needs file overlap.
  const invalidations: WorkJoinInvalidation[] = [];
  for (const mark of input.replaces) {
    const victim = old.find(task => task.id === mark.task);
    const author = incoming.find(task => task.id === mark.by);
    const unit = beforeUnits.find(candidate => candidate.tasks.includes(mark.task));
    if (victim === undefined || author === undefined || unit === undefined || mark.reason.trim() === '') continue;
    if (
      mark.source === 'spec' &&
      !incoming.some(
        step => step.project === victim.project && step.files.some(a => victim.files.some(b => claimsClash(a, b))),
      )
    )
      continue;
    if (invalidations.some(item => item.task === victim.id && item.by === author.id)) continue;
    invalidations.push({
      unit: unit.id,
      task: victim.id,
      by: author.id,
      reason: mark.reason.trim(),
      source: mark.source,
      running: unit.tasks.some(id => old.some(task => task.id === id && task.running)),
    });
  }
  const removed = new Set(invalidations.map(item => item.task));
  const retarget = (task: JoinTask, targets: readonly TaskId[]): TaskId[] => [
    ...new Set(
      targets.flatMap(on =>
        removed.has(on)
          ? invalidations.filter(item => item.task === on && item.by !== task.id).map(item => item.by)
          : [on],
      ),
    ),
  ];
  // A replaced task's dependents wait for its replacement, never become ready because their old blocker disappeared.
  const live = ordered
    .filter(task => (members.has(task.id) || open.has(task.id)) && !removed.has(task.id))
    .map(task => ({
      ...task,
      waitsOn: retarget(task, task.waitsOn),
      orderedBy: retarget(task, task.orderedBy),
    }));
  const waits: WorkJoinWait[] = [];
  for (const task of live) {
    for (const on of [...new Set(task.orderedBy)].sort()) {
      if (members.has(task.id) !== members.has(on) && live.some(candidate => candidate.id === on))
        waits.push({ task: task.id, on, reason: 'dependency' });
    }
  }
  const clashes: WorkJoinImpact['clashes'] = [];
  const edges = new Map(live.map(task => [task.id, task.orderedBy]));
  // The existing graph walk decides reachability, including the file waits already proposed in this preview.
  const reaches = (from: TaskId, to: TaskId): boolean =>
    wouldCycleOver(id => edges.get(id) ?? [], { card: to, on: from }) !== null;
  for (const task of incoming) {
    for (const other of old.filter(candidate => open.has(candidate.id) && candidate.project === task.project)) {
      for (const ours of [...new Set(task.files)].sort()) {
        for (const theirs of [...new Set(other.files)].sort()) {
          if (claimsClash(ours, theirs)) clashes.push({ task: task.id, on: other.id, ours, theirs });
        }
      }
      if (removed.has(other.id) || !clashes.some(clash => clash.task === task.id && clash.on === other.id)) continue;
      // A stored wait already records this claim's ordering or its waiver. Do not reopen it from the file claim.
      if (task.waitsOn.includes(other.id)) continue;
      if (reaches(other.id, task.id) || reaches(task.id, other.id)) continue;
      if (!waits.some(wait => wait.task === task.id && wait.on === other.id)) {
        waits.push({ task: task.id, on: other.id, reason: 'file' });
        edges.set(task.id, [...(edges.get(task.id) ?? []), other.id]);
      }
    }
  }
  const projected = live.map(task => ({
    ...task,
    waitsOn: [
      ...new Set([
        ...task.waitsOn.filter(on => !removed.has(on)),
        ...waits.filter(wait => wait.task === task.id).map(wait => wait.on),
      ]),
    ],
    orderedBy: [...new Set([...task.orderedBy, ...waits.filter(wait => wait.task === task.id).map(wait => wait.on)])],
  }));
  const afterUnits = deriveUnits(projected);
  return {
    ...result,
    units: afterUnits.filter(unit => unit.tasks.some(task => members.has(task))),
    invalidations,
    waits,
    clashes,
    trains: trainMoves(
      trains.positions(
        old.filter(task => open.has(task.id)),
        beforeUnits,
        [],
      ),
      trains.positions(projected, afterUnits, invalidations),
    ),
    approval: invalidations.some(item => item.running) ? 'owner' : 'lead',
  };
}
