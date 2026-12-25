import type { TaskId } from '../../../contract/index.ts';
import type { LoopAnswer, LoopDecision } from '../../../contract/loops-file.ts';

/**
 * LOOP OR NO LOOP (the owner, 24 Dec 10:35 PM: "if user say no loop then no loop. if user say loop then loop"). The ferret decides at triage
 * whether a mistake here hurts: then a loop (rounds), else it builds, runs the checks and reports. The owner's word wins, also over a
 * ferret's later word. Kept in its own small file (`state/board/loops.json`) beside the review marks; this is the port to it.
 */
export interface LoopDecisions {
  /** The decision of `task`, `undefined` when none was made, `unreadable` when the file cannot be read (then a review is asked for, as before). */
  of(task: TaskId): Promise<LoopDecision | 'unreadable' | undefined>;
  /** Writes (or replaces) the decision of `task`. Throws when it cannot be written. */
  decide(task: TaskId, decision: LoopDecision): Promise<void>;
  /** True when the decision says no loop (none, `yes`, or an unreadable file: false, so a review is asked for as before). */
  withoutLoop(task: TaskId): Promise<boolean>;
  /** Whether a triage of a make task must carry the answer: true while Loops is live (without rounds there is nothing to decide). */
  asked(): boolean;
}

/** The words a refused triage shows: what to add, in the shape the command takes. */
export const LOOP_ASKED_WORDS =
  'a make task is triaged with one more answer: does a mistake here hurt? Add --loop yes (then rounds build it) or --loop no (you build it, run its checks and report), with --loop-why "<one line>"; if the owner said it, add --loop-said "<his own words>"';

/** The decision a triage's answer makes, or the sentence that refuses it. Pure and total. */
export type LoopChange =
  | { readonly ok: true; readonly decision: LoopDecision; readonly changed: boolean }
  | { readonly ok: false; readonly words: string };

/**
 * What an answer does to the decision already there. The owner's word stands: a ferret that gives the OTHER answer without new words of his is
 * refused. The same answer again changes nothing (the first row, with its first words, stays). `now` is the instant the row is stamped.
 */
export const loopChange = (
  prior: LoopDecision | undefined,
  answer: LoopAnswer,
  caller: 'ferret' | 'owner',
  now: string,
): LoopChange => {
  const fromOwner = caller === 'owner' || answer.said !== undefined;
  if (prior !== undefined && prior.loop === answer.answer && (prior.by === 'owner' || !fromOwner))
    return { ok: true, decision: prior, changed: false };
  if (prior?.by === 'owner' && !fromOwner)
    return {
      ok: false,
      words: `the owner decided "loop: ${prior.loop}"${prior.words === undefined ? '' : ` (his words: "${prior.words}")`}: only new words of his turn it round, so add --loop-said "<his own words>" if he said it again`,
    };
  const words = answer.said ?? (caller === 'owner' ? answer.why : undefined);
  const decision: LoopDecision = {
    loop: answer.answer,
    why: answer.why,
    by: fromOwner ? 'owner' : 'ferret',
    ...(words === undefined ? {} : { words }),
    at: now,
  };
  return { ok: true, decision, changed: prior?.loop !== answer.answer || prior.by !== decision.by };
};

/** The line the task's page and the plan item show: "Loop: no. A mistake here is easy to see and to undo." */
export const loopLine = (decision: LoopDecision): string =>
  `Loop: ${decision.loop}. ${decision.why.replace(/\s+/gu, ' ').replace(/[.!?]+$/u, '')}.`;
