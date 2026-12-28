/**
 * A TINY TASK THAT GROWS (docs/board.md "A tiny task that grows"). Tiny is what a ferret says BEFORE it changes a file, and such a task has no plan and no yes. When
 * it turns out larger there is a way back: its ferret triages it again and it stands at triage, on the way to its plan. What was changed stays. It is never a way to
 * something smaller, and it takes back no yes: a task with one is not here.
 *
 * Pure and total: no store, no clock.
 */
import { formatTaskRef, type Task, type TriageRecord } from '../../../contract/index.ts';

/** At work with no plan because its own triage called it tiny. A part was sized with the task it is a part of, and what stops a harm goes first. */
export const isTinyAtWork = (task: Task): boolean =>
  task.dropped === null &&
  task.work.stage === 'work' &&
  task.work.triage?.quick === true &&
  task.work.triage.size === 'tiny' &&
  (task.work.kind === 'make' || task.work.kind === 'act') &&
  task.work.origin?.kind !== 'part' &&
  task.work.origin?.kind !== 'mitigation' &&
  task.work.spec?.approved === undefined;

/** Whether a triage says more than "tiny, low risk, no loop": anything less would send the task straight back to work. */
const saysMore = (record: TriageRecord, looped: boolean): boolean =>
  looped || record.size !== 'tiny' || record.risk.level !== 'low' || record.risk.tags.length > 0;

/** Why it went back, as its story says it. */
export const GREW_REASON = 'it turned out larger than tiny: it gets a plan now, and what was changed stays';

/** `task` back at triage when `record` says that it grew; `undefined`: it is no tiny task at work, or the record says nothing larger. A done kept on it was one of the tiny task. */
export const backToTriage = (task: Task, record: TriageRecord, looped: boolean): Task | undefined => {
  if (!isTinyAtWork(task) || !saysMore(record, looped)) return undefined;
  const { doneSignalledAt: _done, ...work } = task.work;
  return { ...task, work: { ...work, stage: 'triage' } };
};

/** Why a triage that says "tiny" once more is refused at work. */
export const stillTinySentence = (task: Pick<Task, 'id'>): string =>
  `${formatTaskRef(task)} is at work as a tiny task already, so there is nothing to triage: go on with it. If it turned out larger, say so (at least --size small), and it gets its plan`;
