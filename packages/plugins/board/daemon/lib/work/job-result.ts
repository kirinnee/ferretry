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
/** What stands where a block of code was: nothing is left out silently, and no raw code reaches the card. */
const CODE_LEFT_OUT = 'Code left out here, it stands in the chat.';

/** A line of the ferret's words that warns of something: it is kept when the rest is cut. */
const WARNING =
  /\b(?:not|never|no|warn(?:s|ing)?|careful|caution|beware|caveat|unchecked|must|only|except|risk|known)\b/iu;

/** The end of a sentence: a full stop, a question or an exclamation mark, and then a space or the end. */
const SENTENCE_END = /[.!?](?=\s|$)/gu;

/**
 * The ferret's own words as the owner reads them: no raw marks of its message (code blocks are left out, backticks, emphasis, heading and quote marks
 * stripped), its lines kept as lines, and, when too long, cut at the end of a sentence with the lines that warn of something kept after it, never one
 * line cut in the middle of a word.
 */
export const plainWords = (words: string, max: number = MAX_WORDS): string => {
  const lines = words
    .replace(/```[\s\S]*?(?:```\n?|$)/gu, `${CODE_LEFT_OUT}\n`)
    .split('\n')
    .map(line =>
      line
        .replace(/^\s{0,3}(?:#{1,6}|>)\s*/u, '')
        .replace(/(\*\*|__|`)/gu, '')
        .replace(/\s+/gu, ' ')
        .trim(),
    )
    .filter(
      (line, at, all) =>
        (line !== '' || (at > 0 && all[at - 1] !== '')) && !(line === CODE_LEFT_OUT && all[at - 1] === CODE_LEFT_OUT),
    );
  const whole = lines.join('\n').trim();
  if (whole.length <= max) return whole;
  const sentenceCut = (text: string, limit: number): string => {
    const head = text.slice(0, limit);
    let end = -1;
    for (const match of head.matchAll(SENTENCE_END)) end = (match.index ?? 0) + 1;
    return end > limit / 3 ? head.slice(0, end) : clipAtWord(text, limit);
  };
  const warnings = lines.filter(line => WARNING.test(line) && line !== '');
  const room = Math.floor(max * 0.7);
  const head = sentenceCut(whole, room);
  const kept: string[] = [];
  let used = head.length;
  for (const line of warnings) {
    if (head.includes(line)) continue;
    const piece = sentenceCut(line, 240);
    if (used + piece.length + 2 > max || kept.length >= 4) break;
    kept.push(piece);
    used += piece.length + 2;
  }
  return kept.length === 0 ? head : `${head}\n${kept.join('\n')}`;
};

/** What the owner reads under the title. */
export const resultWords = (record: ResultRecord): { readonly premise: string; readonly context: string } => ({
  premise: [
    ...(record.notCommitted === true ? [NOT_COMMITTED] : []),
    record.loopsOff === true
      ? 'It is finished.'
      : record.reviewed
        ? 'One other ferret reviewed it.'
        : record.askedLoopNone === undefined
          ? 'Finished without a loop.'
          : `You asked for a loop. None could run: ${NO_LOOP_WHY[record.askedLoopNone]}.`,
  ].join(' '),
  context: record.words === '' ? '' : `${record.by} says: ${plainWords(record.words)}`,
});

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
export const parseResultEntry = (entry: string): TaskId | undefined =>
  /^result:([A-Za-z0-9]+):[0-9]+$/u.exec(entry)?.[1] as TaskId | undefined;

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
