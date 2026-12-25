import { clipAtWord } from '@ferretry/core-asks/contract/v2';
import type { TaskId } from '../../../contract/index.ts';
import type { LoopDecision } from '../../../contract/loops-file.ts';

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
  /** True when the decision says no loop (none, `yes`, or an unreadable file: false, so a review is asked for as before), and for every task while Loops is off. */
  withoutLoop(task: TaskId): Promise<boolean>;
}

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
