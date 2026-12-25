/**
 * A JOB ENDS ON ONE PLAIN RESULT ITEM (docs/board.md "A job ends on one result item"): a tiny one, and a bigger one that was decided to
 * need no loop. Its ferret does it and tells the owner with one item. When it told him nothing, the Board does, in the ferret's own closing
 * words: "Done: <title>", "Nova says: …", Got it. The Board has not seen what the ferret says it checked, so the words stay the ferret's; it
 * judges nothing and warns of nothing. Pure and total; the service is `job-result-service.ts`.
 */
import { clipAtWord } from '@ferretry/core-asks/contract/v2';
import type { Task, TaskId } from '../../../contract/index.ts';
import { DONE_PREFIX } from '../board/signal-done.ts';
import { NOT_COMMITTED } from './not-committed.ts';
import type { NoRoundsWhy } from './review-gate.ts';
import { isHisAsk } from './triage-first.ts';

/** What the owner reads of a finished job. */
export interface ResultRecord {
  readonly task: Pick<Task, 'id' | 'title'>;
  /** The name of its ferret, and what it said when it was through ('' when it said nothing). */
  readonly by: string;
  readonly words: string;
  /** Whether a round passed it: the Board's own mark, never the ferret's word. */
  readonly reviewed: boolean;
  /** The small notes of a loop's pass, one line each; none for any other result. With notes the item has a second press. */
  readonly notes: readonly string[];
  /** The checks that were green on a loop's passed commit; none for any other result. */
  readonly checks: readonly string[];
  /** The loop handed it in: the words are the loop's own, not a ferret's closing words. */
  readonly byLoop: boolean;
  /** The result of a repair of a pass's small notes, and whether its commit was added; absent: a pass or another result. */
  readonly repair?: 'landed' | 'not-landed';
  /** Loops is off: the item says no word of a loop or a review. */
  readonly loopsOff?: true;
  /** Set when the OWNER said loop and none could run here: why (the reason the gate gives); the item then says so instead of only "Finished without a loop.". */
  readonly askedLoopNone?: NoRoundsWhy;
  /** Whether git says that the change lies in the folder uncommitted. */
  readonly notCommitted?: boolean;
}

/** Why no loop could run, as the owner reads it after "None could run:". */
const NO_LOOP_WHY: Readonly<Record<NoRoundsWhy, string>> = {
  'one-runtime': 'this computer has only one runtime',
  'no-git': 'the folder has no git',
  'no-plan': 'there was no plan with your yes to review it against',
  'empty-part': 'its own part of the plan is empty',
};

/** The owner's own ask that was triaged. A helper's task, and one a ferret began for itself, end with their lead. */
export const isHisJob = (task: Task): boolean =>
  task.parent === null &&
  task.dropped === null &&
  isHisAsk(task) &&
  task.history.some(event => event.type === 'triaged');

/** Tiny by its triage, whether it was built straight on or by a loop. */
export const isTiny = (task: Pick<Task, 'work'>): boolean => task.work.triage?.size === 'tiny';

/** How much of the ferret's words stands on the item: a last line can be a whole report, which stays in the chat. */
const MAX_WORDS = 1_200;
/** The small notes the item lists: the rest are counted, and the press repairs every one of them all the same. */
const MAX_NOTES_SHOWN = 15;

const clipped = (words: string): string => (words.length > MAX_WORDS ? clipAtWord(words, MAX_WORDS) : words);

/** The first line: what happened, and never a review that did not take place. */
const premiseOf = (record: ResultRecord): string => {
  if (record.loopsOff === true) return 'It is finished.';
  if (record.repair === 'landed')
    return 'The loop passed it. Then one ferret went through the small notes. No other ferret reviewed the repair.';
  if (record.repair === 'not-landed')
    return 'The loop passed it. The repair of the small notes added nothing. No other ferret reviewed it.';
  if (record.byLoop) return 'The loop passed it: other ferrets reviewed it.';
  if (record.reviewed) return 'One other ferret reviewed it.';
  return record.askedLoopNone === undefined
    ? 'Finished without a loop.'
    : `You asked for a loop. None could run: ${NO_LOOP_WHY[record.askedLoopNone]}.`;
};

/** What the owner reads under the title. */
export const resultWords = (record: ResultRecord): { readonly premise: string; readonly context: string } => {
  const said =
    record.words === '' ? '' : record.byLoop ? clipped(record.words) : `${record.by} says: ${clipped(record.words)}`;
  // Only the count: the names of the checks are commands and files, and they stay on the task.
  const count = record.checks.length;
  const checks = count === 0 ? '' : `Its ${count === 1 ? 'check' : `${String(count)} checks`} passed.`;
  const shown = record.notes.slice(0, MAX_NOTES_SHOWN).map(note => `- ${note}`);
  const more = record.notes.length - shown.length;
  const notes =
    record.notes.length === 0
      ? ''
      : [
          `Small notes (${String(record.notes.length)}):`,
          ...shown,
          ...(more > 0 ? [`...and ${String(more)} more.`] : []),
        ].join('\n');
  return {
    premise: [...(record.notCommitted === true ? [NOT_COMMITTED] : []), premiseOf(record)].join(' '),
    context: [said, checks, notes].filter(part => part !== '').join('\n\n'),
  };
};

/**
 * The presses of a result item: "Got it", and "Repair them all" only when there are small notes and somebody here repairs them. A press
 * nobody takes would still count as the answer, and the notes would be gone.
 */
export const GOT_IT = 'got-it';
export const REPAIR_ALL = 'repair-all';
export const resultPresses = (
  record: Pick<ResultRecord, 'notes'>,
  canRepair: boolean,
): readonly { readonly id: string; readonly label: string; readonly detail: string }[] => [
  { id: GOT_IT, label: 'Got it', detail: 'You have read it.' },
  ...(record.notes.length === 0 || !canRepair
    ? []
    : [
        {
          id: REPAIR_ALL,
          label: 'Repair them all',
          detail: 'One ferret fixes every small note, with no loop, and you are shown a new result.',
        },
      ]),
];

/** When its last work began and when that was finished; `undefined` while it is not. */
export interface Finish {
  readonly begunAt: string;
  readonly at: string;
}

const FINISHED: readonly string[] = ['built', 'proven', 'done'];
export const finishOf = (task: Pick<Task, 'work' | 'history' | 'createdAt'>): Finish | undefined => {
  if (!FINISHED.includes(task.work.stage)) return undefined;
  const begun = task.history.findLastIndex(event => event.type === 'staged' && event.to === 'work');
  const finished = task.history.slice(begun + 1).find(event => event.type === 'staged' && FINISHED.includes(event.to));
  return finished === undefined ? undefined : { begunAt: task.history[begun]?.at ?? task.createdAt, at: finished.at };
};

/** Where a result of this finish can begin: the finish before it, else when the task was made. */
export const roomForResult = (task: Pick<Task, 'history' | 'createdAt'>, finish: Finish): string =>
  task.history.findLast(
    event =>
      event.type === 'staged' && FINISHED.includes(event.to) && Date.parse(event.at) < Date.parse(finish.begunAt),
  )?.at ?? task.createdAt;

/**
 * Whether a Got it from BEFORE this work began can be its result: a ferret that built first and was sent back for its plan told the owner then. The caller knows that
 * it was built by then and nothing was changed since, and that the ferret has no other task an item without a name could be about.
 */
export const toldEarlier = (id: TaskId, room: string, item: OwnItem): boolean =>
  item.gotIt && (item.tasks.length === 0 || item.tasks.includes(id)) && Date.parse(item.at) >= Date.parse(room);

const RESULT = 'result:';
/** One item per finish: a job that was opened again and finished again has a new result. */
export const resultEntry = (id: TaskId, finish: Finish): string => `${RESULT}${id}:${String(Date.parse(finish.at))}`;
/** One item per pass of a loop, by the time of the pass. */
export const passEntry = (id: TaskId, at: number): string => `${RESULT}${id}:${String(at)}`;
/** Every result item of the task: what the loop handed in and what the finish raised. */
export const resultPrefix = (id: TaskId): string => `${RESULT}${id}:`;
/** The task and the time of the pass an item is about; `undefined` when the entry is another's. */
export const parsePassEntry = (entry: string): { readonly task: TaskId; readonly at: number } | undefined => {
  const found = /^result:([A-Za-z0-9]+):([0-9]+)$/u.exec(entry);
  return found === null ? undefined : { task: found[1] as TaskId, at: Number(found[2]) };
};
export const parseResultEntry = (entry: string): TaskId | undefined => parsePassEntry(entry)?.task;

/** What the ferret said last: with its done, else in the chat (`last`), else as the reason of its move. */
export const closingWords = (task: Pick<Task, 'history'>, finish: Finish, last: string | undefined): string => {
  const since = task.history.filter(event => Date.parse(event.at) >= Date.parse(finish.begunAt));
  const done = since.findLast(event => event.type === 'note' && event.text.startsWith(DONE_PREFIX));
  if (done?.type === 'note') return done.text.slice(DONE_PREFIX.length).trim();
  if (last !== undefined && last.trim() !== '') return last.trim();
  const move = since.findLast(event => event.type === 'staged' && event.actor.kind === 'ferret');
  return move?.type === 'staged' ? (move.reason ?? '') : '';
};

/** An item the ferret raised itself, as far as it matters here. */
export interface OwnItem {
  readonly id: string;
  /** Its first page: title, what it is about, where it stands, what it needs. */
  readonly words: string;
  /** Whether it offers, or offered in an earlier round, to commit the change: only a result does. */
  readonly offersCommit: boolean;
  /** What he pressed on that offer, when it is the last thing asked on it: `commit`, or anything else (`left`). */
  readonly answered?: 'commit' | 'left';
  /** The tasks it names; none: it lies on its topic alone. */
  readonly tasks: readonly string[];
  readonly at: string;
  readonly open: boolean;
  /** Whether it only wants to be read. */
  readonly gotIt: boolean;
}

/** Whether the owner reads the result of this job there already, so that nothing more is said. */
export const tellsResult = (id: TaskId, finish: Finish, item: OwnItem): boolean => {
  if (item.tasks.includes(id) && (item.gotIt || item.offersCommit)) return true;
  if (item.tasks.length > 0 && !item.tasks.includes(id)) return false;
  return Date.parse(item.at) >= Date.parse(finish.begunAt) && (item.gotIt || item.open || item.offersCommit);
};
