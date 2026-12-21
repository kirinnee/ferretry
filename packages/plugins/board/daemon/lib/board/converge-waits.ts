/** Retargeting preserves every independent hold. Implication comes from event facts, never event enumeration order. */
import {
  isCardBlockEvent,
  isShipWait,
  isStoredUntil,
  type BoardDependency,
  type Task,
} from '../../../contract/index.ts';
import { livePrs } from '../../../contract/pr-selection.ts';
import { freedEventOf } from '../work/open.ts';
import { BoardError } from './errors.ts';

/** graph.ts targetEvents: done records a make build; a linked release requires a build and (PrLinkSchema) a merged PR.
 * Proof milestones are independent of build milestones, so proven does NOT absorb built. */
const MAKE_IMPLIES: Readonly<Record<string, readonly string[]>> = {
  done: ['approved', 'built'],
  released: ['built', 'merged'],
};
/** Non-make Work tasks do not build. Legacy stored shipped/released spellings both mean done (happenedFor). */
const OTHER_WORK_IMPLIES: Readonly<Record<string, readonly string[]>> = {
  done: ['approved'],
  released: ['merged'],
};
/** Legacy facts are lane facts (targetEvents + isBlockerDone), not PR facts: release never implies merge here. */
const LANE_IMPLIES: Readonly<Record<string, readonly string[]>> = {
  built: ['approved'],
  proven: ['approved', 'built', 'released'],
  done: ['approved', 'built', 'proven', 'released'],
  released: ['approved', 'built'],
};

const conditionOf = (row: BoardDependency, target: Task | undefined): string => {
  if (row.freedBy === undefined && isStoredUntil(row.until)) {
    if (target === undefined) return `stored:${row.until}`;
    if (target.work !== undefined && target.work.kind !== 'make') return 'done';
  }
  return freedEventOf(row.until, row.freedBy);
};
const waiver = (row: BoardDependency): boolean => row.override !== undefined && isShipWait(row.until);
const ordered = (a: BoardDependency, b: BoardDependency): readonly BoardDependency[] =>
  JSON.stringify(a) <= JSON.stringify(b) ? [a, b] : [b, a];

/** One row only when it entails the other. Otherwise BOTH rows survive and the retarget preview must refuse. */
export function convergeWaits(
  a: BoardDependency,
  b: BoardDependency,
  target: Task | undefined,
): readonly BoardDependency[] {
  if (a.task.id !== b.task.id || a.task.machineId !== b.task.machineId)
    throw new BoardError('invalid', 'only waits on the same task can converge');
  if (
    target !== undefined &&
    (target.id !== a.task.id || (a.task.machineId !== undefined && a.task.machineId !== target.machineId))
  )
    throw new BoardError('invalid', 'the convergence target must match its waits');
  const freeA = a.override !== undefined || a.freedAt !== undefined;
  const freeB = b.override !== undefined || b.freedAt !== undefined;
  // The owner's override on a SHIP wait is the file queue's waiver (`merge-gate.ts` `waived`), a fact of its own beside whatever
  // else the task waits on that target for: one row cannot hold both, so both stay and the caller refuses what it cannot keep.
  if (freeA !== freeB && waiver(freeA ? a : b)) return ordered(a, b);
  if (freeA !== freeB) return [freeA ? b : a];
  const both = ordered(a, b);
  // Two freed rows: the one that is the waiver stays (a row freed by a person's event or by a build is history).
  if (freeA) return [waiver(a) ? a : waiver(b) ? b : both[0]!];
  const first = conditionOf(a, target),
    second = conditionOf(b, target);
  // Unknown/manual events free each row by hand, so matching labels alone do not imply matching holds.
  if (first === second && isCardBlockEvent(first)) return [both[0]!];
  const implies: Readonly<Record<string, readonly string[]>> =
    target === undefined
      ? {}
      : target.work === undefined
        ? LANE_IMPLIES
        : target.work.kind === 'make'
          ? MAKE_IMPLIES
          : OTHER_WORK_IMPLIES;
  // The PRs of the spec that stands (E3' PR selection): an old version's PR does not make 'released' imply 'merged'.
  const hasPr = target !== undefined && livePrs(target).length > 0;
  if (Object.hasOwn(implies, first) && implies[first]!.includes(second) && (second !== 'merged' || hasPr)) return [a];
  if (Object.hasOwn(implies, second) && implies[second]!.includes(first) && (first !== 'merged' || hasPr)) return [b];
  return both;
}
