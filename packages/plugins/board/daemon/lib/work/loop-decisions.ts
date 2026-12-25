import { clipAtWord } from '@ferretry/core-asks/contract/v2';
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
  /** What the file holds, also while Loops is off: only for what a task was already on its way to, never for a word. */
  kept(task: TaskId): Promise<LoopDecision | 'unreadable' | undefined>;
  /** Writes (or replaces) the decision of `task`. Throws when it cannot be written. */
  decide(task: TaskId, decision: LoopDecision): Promise<void>;
  /** True when the decision says no loop (none, `yes`, or an unreadable file: false, so a review is asked for as before), and for every task while Loops is off. */
  withoutLoop(task: TaskId): Promise<boolean>;
  /** Whether a triage of a make task must carry the answer: true while Loops is live (without rounds there is nothing to decide). */
  asked(): boolean;
}

/** The words a refused triage shows: what to add, in the shape the command takes. */
export const LOOP_ASKED_WORDS =
  'a make task is triaged with one more answer: does a mistake here hurt? Add --loop yes (then rounds build it) or --loop no (you build it, run its checks and report), with --loop-why "<one line>"; if the owner said it, add --loop-said "<his own words>"';

/** What an answer comes to where Loops is off: said once, nothing is written. */
export const LOOPS_OFF_WORDS = 'Loops is off, so there is no such answer to give: go on without it';

/** The decision a triage's answer makes, or the sentence that refuses it. Pure and total. */
export type LoopChange =
  | { readonly ok: true; readonly decision: LoopDecision; readonly changed: boolean }
  | { readonly ok: false; readonly words: string };

/**
 * What an answer does to the decision already there. The owner's word stands: a ferret that gives the OTHER answer without new words of his is
 * refused. The same answer again changes nothing (the first row, with its first words, stays). `now` is the instant the row is stamped.
 * `ran`: a round of the task has run already. From then on a ferret's own yes is no longer its to take back: the ferret whose work a round
 * sent back would switch the review off. No to yes stays free, and the owner's word counts at any time. `not-known`: the Board started a moment ago and Loops has not yet said which
 * runs there are, so a yes waits that moment (a first answer does not: every triage would).
 * `hisPlan`: the plan with this answer was put before the owner or has the owner's yes. The answer is then part of what the owner says yes to, so a
 * ferret turns it round in neither direction: no to yes would start paid rounds against that yes, yes to no would drop the check it promises. No
 * answer yet reads as a yes, since the plan then promises the check.
 */
export const loopChange = (
  prior: LoopDecision | undefined,
  answer: LoopAnswer,
  caller: 'ferret' | 'owner',
  now: string,
  ran: boolean | 'not-known' = false,
  hisPlan = false,
): LoopChange => {
  const fromOwner = caller === 'owner' || answer.said !== undefined;
  if (prior !== undefined && prior.loop === answer.answer && (prior.by === 'owner' || !fromOwner))
    return { ok: true, decision: prior, changed: false };
  if (prior?.by === 'owner' && !fromOwner)
    return {
      ok: false,
      words: `the owner decided "loop: ${prior.loop}"${prior.words === undefined ? '' : ` (his words: "${prior.words}")`}: only new words of his turn it round, so add --loop-said "<his own words>" if he said it again`,
    };
  if (hisPlan && !fromOwner && answer.answer !== (prior?.loop ?? 'yes'))
    return {
      ok: false,
      words: `the plan of this task says "loop: ${prior?.loop ?? 'yes'}", and the owner reads it or has approved it: it is not yours to change now. Ask the owner on the agenda; if the owner says so, add the owner’s own words (--said on \`fy task loop\`, --loop-said on \`fy task triage\`)`,
    };
  if (ran === 'not-known' && prior?.loop === 'yes' && answer.answer === 'no' && !fromOwner)
    return {
      ok: false,
      words:
        'the Board started a moment ago and does not know yet whether a round runs on this task: ask again in a minute',
    };
  if (ran === true && answer.answer === 'no' && !fromOwner)
    return {
      ok: false,
      words:
        'a round has already run on this task, so its review is not yours to switch off: fix what the round found. If the owner said no loop, add the owner’s own words (--said on `fy task loop`, --loop-said on `fy task triage`)',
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

/** When a plan is done whose Built check is "merged green". */
export const MERGED_GREEN = 'It is done when it is merged and the tests are green.';
/** What is true of such a plan where rounds are in use: no round can read it (it names no check), whatever the loop answer is. */
export const DONE_BY_MERGE = `No other ferret checks it. ${MERGED_GREEN}`;
/** Behind "Loop: yes …" of such a plan: why there is none. */
export const LOOP_BUT_MERGE = 'But no loop runs for this plan: only its tests check it.';
/** And what to press for one, when a FERRET chose the loop: an owner who said "use a loop" is never asked to say it again. */
export const CHANGE_FOR_LOOP = 'If you want a loop, press Change and say so.';
/** What the ferret is told instead when the OWNER said it: the plan has to name a check, and that is the ferret's to write. */
export const OWNER_WANTS_LOOP =
  'the owner wants a loop, and a loop cannot read a plan whose Built check is only "merged green": name a check there that can be run, `- run: <command> (proves G1)`, and write the plan with `fy task spec`';

/** The owner's words on that line: the whole of them stands in the task's history. */
const SAID_LENGTH = 160;

/**
 * The line the plan item shows: "Loop: no. A mistake here is easy to see and to undo." When the owner said it, the owner's own words stand
 * there instead of a ferret's why, so the owner sees what was taken for their word: 'Loop: yes. You said: "loop it" (told by Ada).' `teller`:
 * the ferret that brought the words, when it is known.
 */
export const loopLine = (decision: LoopDecision, teller?: string): string => {
  const line = (text: string): string => text.replace(/\s+/gu, ' ').trim();
  if (decision.by === 'owner' && decision.words !== undefined)
    return `Loop: ${decision.loop}. You said: "${clipAtWord(line(decision.words), SAID_LENGTH)}"${teller === undefined ? '' : ` (told by ${teller})`}.`;
  return `Loop: ${decision.loop}. ${line(decision.why).replace(/[.!?]+$/u, '')}.`;
};
