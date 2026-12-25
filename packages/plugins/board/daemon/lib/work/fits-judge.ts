/**
 * WHAT A TASK IS TO A PLAN THAT FITS IT: the facts about another task that decide whether a line of `## Fits with the open work`
 * may name it, and the one sentence for each way it may not. Pure: the caller hands over the tasks it found.
 *
 * - `exists`: the id is a task of the board; - `same project`: a plan fits the open work of ITS project only; - `not finished`:
 *   there is nothing left to join, replace or wait for; - `not itself`; - `not being built` for `replaces`: a ferret is never
 *   stopped by a yes (the way out is `waits for`); - a plan that needs no yes from the owner may not join or replace anything.
 *
 * Every fault of every line comes back at once, so a ferret fixes them in one go and never in three refusals one after the other.
 */
import { type CardStage, type Task, formatTaskRef } from '../../../contract/index.ts';
import type { FitsLine } from '../../../contract/work/fits.ts';

/** The stages after which a task is finished: it shipped, failed, was dropped or was replaced. */
const FINISHED_STAGES: ReadonlySet<CardStage> = new Set<CardStage>([
  'proven',
  'done',
  'failed',
  'dropped',
  'superseded',
]);

/** Finished: nothing is left of it to fit with. */
export const isFinished = (task: Task): boolean =>
  task.dropped !== null || (task.work !== undefined && FINISHED_STAGES.has(task.work.stage));

/**
 * A ferret is building it now: it stands at work with someone assigned or an open dispatcher intent (rounds), or it is built and
 * its proof is live. A task a yes would close under a running ferret is the one case this build refuses (`replaces`).
 */
export const isBeingBuilt = (task: Task): boolean => {
  const work = task.work;
  if (work === undefined) return false;
  if (work.stage === 'work')
    return task.assignee !== null || (work.intent !== undefined && work.intent.outcome === undefined);
  return work.stage === 'built' && work.proof !== undefined;
};

/**
 * Why a yes may not CLOSE this task (`replaces`), or `undefined` when it may: a ferret is building it, it is built and its pull request
 * waits for its check (the work is done, closing it throws that away), or one of its parts is at work or built (`drop` looks at the
 * task alone, so the parent would close over them). `parts` are all the parts under it, at any depth.
 */
const underWayWords = (task: Task, parts: readonly Task[] = []): string | undefined => {
  if (isBeingBuilt(task)) return 'is being built';
  if (task.work?.stage === 'built') return 'is built and waits for its check';
  // A PART counts as soon as it stands at work, even with nobody on it yet: it only waits for its turn, and the scheduler never looks at a
  // closed parent, so it would be started later under a task the yes has closed.
  const part = parts.find(each => !isFinished(each) && (each.work?.stage === 'work' || each.work?.stage === 'built'));
  return part === undefined ? undefined : `has a part (${formatTaskRef(part)}) that is at work or built`;
};

/** What the owner reads of where a task stands, in one or two words. */
export const stateWords = (task: Task): string => {
  const stage = task.work?.stage;
  if (stage === undefined) return 'new';
  if (isBeingBuilt(task)) return 'being built';
  if (stage === 'work') return 'ready';
  if (stage === 'plans') return 'plan';
  return stage;
};

export interface FitsContext {
  /** The task whose plan this is. */
  readonly subject: Pick<Task, 'id' | 'projectId'>;
  /** What was found for each id the lines name: the task, or `undefined` when there is none. */
  readonly found: ReadonlyMap<string, Task | undefined>;
  /** The plan will go to the owner for his yes (only then may it join or replace a task). */
  readonly ownerSaysYes: boolean;
  /** The loop a wait of the subject on this task would close (`&F1 -> &F7 -> &F1`), or `null`; absent when the board cannot say. */
  readonly cycle?: (id: string) => string | null;
  /** Every part under a task, at any depth (what a `replaces` would close over); absent = none known. */
  readonly parts?: (id: string) => readonly Task[];
}

/** The ways a line may not name its task, one sentence each, in the order the lines were written. */
export const judgeFits = (lines: readonly FitsLine[], context: FitsContext): readonly string[] => {
  const faults: string[] = [];
  for (const line of lines) {
    if (line.task === undefined) continue;
    const ref = `&${line.task}`;
    if (line.task === context.subject.id) {
      faults.push(`${ref} is this task itself: it cannot join, replace or wait for itself`);
      continue;
    }
    const task = context.found.get(line.task);
    if (task === undefined) {
      faults.push(`${ref} is not a task of this board: copy the id from the open-work list`);
      continue;
    }
    if (task.projectId !== context.subject.projectId) {
      faults.push(`${formatTaskRef(task)} is in another project: a plan fits the open work of its own project`);
      continue;
    }
    if (isFinished(task)) {
      faults.push(
        `${formatTaskRef(task)} is finished: there is nothing left to ${verbOf(line)} (it is not in the open-work list)`,
      );
      continue;
    }
    const loop = line.kind === 'waits' ? (context.cycle?.(line.task) ?? null) : null;
    if (loop !== null) {
      faults.push(
        `${formatTaskRef(task)} already waits for this task, directly or through others: waiting for it would close a loop (${loop})`,
      );
      continue;
    }
    const underWay = line.kind === 'replaces' ? underWayWords(task, context.parts?.(line.task)) : undefined;
    if (underWay !== undefined) {
      faults.push(
        `${formatTaskRef(task)} ${underWay}: write \`waits for ${formatTaskRef(task)}\`, a yes never stops a ferret`,
      );
      continue;
    }
    if ((line.kind === 'replaces' || line.kind === 'joins') && !context.ownerSaysYes)
      faults.push(
        `\`${line.kind} ${ref}\` needs the owner's yes and this plan has none: write \`waits for ${ref}\`, or get the owner’s yes to the plan first (he is asked by itself)`,
      );
  }
  return faults;
};

const verbOf = (line: FitsLine): string =>
  line.kind === 'joins' ? 'join' : line.kind === 'replaces' ? 'replace' : 'wait for';

/**
 * LOOK AGAIN AT THE YES: between the writing and the yes the task a line names may have changed. What no longer fits is NOT done and
 * is told; the rest of the yes holds. `waits for` never needs this look: a wait on a finished task is simply already free.
 */
interface FitsStill {
  readonly line: FitsLine;
  /** `undefined` when the line still fits and is done; else the one sentence that says why it was left out. */
  readonly leftOut?: string;
}

export const lookAgain = (
  lines: readonly FitsLine[],
  subject: Pick<Task, 'projectId'>,
  found: ReadonlyMap<string, Task | undefined>,
  partsOf: (id: string) => readonly Task[] = () => [],
): readonly FitsStill[] =>
  lines.map(line => {
    if (line.task === undefined || line.kind === 'waits') return { line };
    const ref = `&${line.task}`;
    const task = found.get(line.task);
    if (task === undefined || task.projectId !== subject.projectId)
      return {
        line,
        leftOut: `${ref} is no longer a task of this project: not ${line.kind === 'joins' ? 'joined' : 'replaced'}`,
      };
    if (isFinished(task))
      return {
        line,
        leftOut: `${formatTaskRef(task)} finished since the plan was written: not ${line.kind === 'joins' ? 'joined' : 'replaced'}`,
      };
    const underWay = line.kind === 'replaces' ? underWayWords(task, partsOf(line.task)) : undefined;
    if (underWay !== undefined)
      return {
        line,
        leftOut: `${formatTaskRef(task)} ${underWay} now: not replaced, a yes never stops a ferret (write \`waits for ${formatTaskRef(task)}\`)`,
      };
    return { line };
  });
