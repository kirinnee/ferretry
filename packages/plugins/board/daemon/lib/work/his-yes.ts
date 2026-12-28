/**
 * IS THERE A YES OF THE OWNER'S THAT STILL COUNTS? The ONE question every road to plans, work, built, proven and done asks, from whatever
 * stage a task comes (docs/board.md "The board is wrong: say so"). It is read from the task and its story, never guessed from the stage.
 *
 * FOR A DEED (an act, or a task about sign-in, money, deleting or going live) EACH OF THEM SERVES ONCE: it counts only when it is younger than the last step
 * back from built or done. So the plan's yes, "just do it, no plan" and the press on "Build it" are one rule and not three.
 */
import type { CardPhase, Task } from '../../../contract/index.ts';
import { fourAtTheEnd } from './never-tiny.ts';
import { BEFORE_WORK, goIn } from './owner-go.ts';
import { isPhase, rank, sinceStepBack } from './step-back.ts';

/** `plan`: an approved plan. `leave`: his "no plan". `tiny`: it needs none. `mitigation`: the harm is stopped first. `answer`: a find-out that has its answer. */
export type StandingYes = 'plan' | 'leave' | 'tiny' | 'mitigation' | 'answer';

/** What makes a mitigation hard to undo, so that only a plan the owner said yes to starts it (`whoApproves` asks him for the same). */
const HARD: ReadonlySet<string> = new Set(['data', 'money', 'hard-to-undo']);

/** Whether the task is about one of the four, its plan's own Risk part read with or without a yes on it. */
const isFour = (task: Task): boolean => {
  const { spec } = task.work;
  const read = spec === undefined ? task : { ...task, work: { ...task.work, spec: { ...spec, approved: READ } } };
  return fourAtTheEnd(read) !== undefined;
};
const READ = { via: 'none' as const, at: '1970-01-01T00:00:00.000Z' };

/** Something done in the world, or about one of the four: doing it a second time is another deed. */
export const isDeed = (task: Task): boolean => task.work.kind === 'act' || (task.work.kind === 'make' && isFour(task));

/**
 * When the owner let it begin without a plan, if that is what it stands on: the move to work that quoted him. The Board writes such a move
 * only when the words are his (`BuiltFirstService.onHisWord`). Back before work, it is over.
 */
const leaveOf = (task: Pick<Task, 'history'>): string | undefined =>
  task.history.reduce<string | undefined>((leave, event) => {
    if (event.type === 'superseded') return undefined;
    if (event.type !== 'staged' || !isPhase(event.to)) return leave;
    if (rank(event.to) < rank('work')) return undefined;
    return event.to === 'work' &&
      BEFORE_WORK.has(event.from ?? '') &&
      event.actor.kind === 'ferret' &&
      goIn(event.reason)
      ? event.at
      : leave;
  }, undefined);

/** Whether it is at work on the owner's own "no plan", and that word still counts. */
export const onHisLeave = (task: Task): boolean => {
  const leave = leaveOf(task);
  return leave !== undefined && (!isDeed(task) || sinceStepBack(task, leave));
};

/** The yes `task` may go to `to` on, or `undefined`: there is none that still counts. */
export const yesThatCounts = (task: Task, to: CardPhase): StandingYes | undefined => {
  const { kind, spec, triage, origin } = task.work;
  const deed = isDeed(task);
  const counts = (at: string | undefined): boolean => !deed || sinceStepBack(task, at);
  if (spec?.approved !== undefined && counts(spec.approved.at)) return 'plan';
  if (onHisLeave(task)) return 'leave';
  if (triage === undefined) return undefined;
  const triaged = task.history.findLast(event => event.type === 'triaged')?.at;
  if (triage.quick === true && kind !== 'find-out' && counts(triaged)) return 'tiny';
  if (origin?.kind === 'mitigation' && !triage.risk.tags.some(tag => HARD.has(tag)) && counts(triaged))
    return 'mitigation';
  return kind === 'find-out' && to === 'done' && !isFour(task) ? 'answer' : undefined;
};
