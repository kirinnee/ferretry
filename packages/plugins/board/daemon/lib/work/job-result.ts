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
/** What stands where a block of code was left out of a long text: nothing is left out silently. */
const CODE_LEFT_OUT = 'Code left out here.';
/** The line that says a text was cut: a cut at the end of a sentence looks like the whole of it. */
const SHORTENED = 'Shortened. Its full words are longer.';
/** Above the lines that warn: they come from further down in the ferret's words, and stand first so that a phone shows them before the buttons. */
const WARNS = 'Read first, from further down:';
/** Between those lines and the beginning: a list of points would otherwise run into the lines above it as ONE list. */
const START = 'From the start:';

/** The words that warn of something for certain: they are taken first, and from the END of the text (a ferret warns last). */
const STRONG =
  /\b(?:warning|warns?|warned|careful|caution|beware|caveat|cannot|can['\u2019]t|couldn['\u2019]t|didn['\u2019]t|doesn['\u2019]t|don['\u2019]t|isn['\u2019]t|wasn['\u2019]t|weren['\u2019]t|haven['\u2019]t|hasn['\u2019]t|won['\u2019]t|never|not|unable|fail(?:s|ed|ing)?|skipped|untested|unchecked|deleted|lost|danger|risk)\b/iu;
/** The words that often warn: only taken when the strong ones leave room. */
const WEAK = /\b(?:no|only|must|except|known)\b/iu;

/** The end of a sentence: a full stop, a question or an exclamation mark, and then a space or the end. */
const SENTENCE_END = /(?:[.!?](?=\s|$)|(?=\n))/gu;

const sentenceCut = (text: string, limit: number): string => {
  const head = text.slice(0, limit);
  let end = -1;
  for (const match of head.matchAll(SENTENCE_END)) end = match[0] === '' ? (match.index ?? 0) : (match.index ?? 0) + 1;
  return end > limit / 3 ? head.slice(0, end) : clipAtWord(text, limit);
};

/** One warning sentence that is too long: the part around its warning word, never its first characters alone. */
const around = (sentence: string, limit: number): string => {
  if (sentence.length <= limit) return sentence;
  const at = (STRONG.exec(sentence) ?? WEAK.exec(sentence))?.index ?? 0;
  const from = Math.max(0, at - Math.floor(limit / 3));
  const piece = sentence.slice(from, from + limit);
  return `${from > 0 ? '… ' : ''}${piece.trim()}${from + limit < sentence.length ? ' …' : ''}`;
};

/** The closed blocks of code: a line that warns stays as an ordinary line, the rest becomes one line that says code was left out. An unclosed block is left as it is. */
const withoutCode = (text: string): string =>
  text.replace(/```[^\n]*\n([\s\S]*?)```[ \t]*\n?/gu, (_block, inside: string) => {
    const kept = inside
      .split('\n')
      .map(line => line.trim())
      .filter(line => line !== '' && STRONG.test(line));
    return [CODE_LEFT_OUT, ...kept].join('\n') + '\n';
  });

/**
 * The ferret's own words as the owner reads them. A text that fits goes on as it was written (the page draws it as Markdown). A text that does not is
 * cut at the end of a sentence, its code blocks left out with a line that says so, the sentences that warn of something (the strong words first, and
 * from the END) kept ABOVE it as a list, and one line that says it was cut. No mark is taken out of a name or a path.
 */
export const plainWords = (words: string, max: number = MAX_WORDS): string => {
  const text = words.trim();
  if (text.length <= max) return text;
  const whole = withoutCode(text).trim();
  // It fits once its code is left out: all of it stands, and the line that says code was left out says enough.
  if (whole.length <= max) return whole;
  const room = Math.floor(max * 0.6);
  const head = sentenceCut(whole, room).trim();
  const rest = whole.slice(head.length);
  const sentences = rest
    .split(/\n+|(?<=[.!?])\s+/u)
    .map(sentence => sentence.trim().replace(/^[-*]\s+/u, ''))
    .filter(sentence => sentence !== '' && sentence !== CODE_LEFT_OUT);
  const pick = (pattern: RegExp, taken: readonly string[]): string[] => {
    const found = sentences.filter(sentence => pattern.test(sentence) && !taken.includes(sentence));
    return found.slice(-4);
  };
  const strong = pick(STRONG, []);
  const weak = strong.length >= 4 ? [] : pick(WEAK, strong);
  const chosen = new Set([...strong, ...weak.slice(-(4 - strong.length))]);
  // Filled from the LAST warning backwards (a ferret warns last), then put back in the order of the text.
  const kept: { readonly piece: string; readonly strong: boolean }[] = [];
  let used = head.length + SHORTENED.length + WARNS.length + START.length + 10;
  for (const sentence of sentences.filter(each => chosen.has(each)).toReversed()) {
    const piece = around(sentence, 300);
    if (used + piece.length + 4 > max) continue;
    kept.unshift({ piece, strong: strong.includes(sentence) });
    used += piece.length + 4;
  }
  // A block of code left out beyond the head is said once, so the hole is never silent.
  const codeSaid = rest.includes(CODE_LEFT_OUT) ? ['', CODE_LEFT_OUT] : [];
  // The warnings stand FIRST: on a phone the owner reaches the buttons before the end of a long text, and must know there is a warning.
  return [
    // The strong ones ("cannot come back") stand on top of the weak ones ("only a rename"), each in the order of the text.
    ...(kept.length === 0
      ? []
      : [
          WARNS,
          ...[...kept.filter(each => each.strong), ...kept.filter(each => !each.strong)].map(each => `- ${each.piece}`),
          '',
          START,
          '',
        ]),
    head,
    ...codeSaid,
    '',
    SHORTENED,
  ].join('\n');
};

/** The small notes the item lists: the rest are counted, and the press repairs every one of them all the same. */
const MAX_NOTES_SHOWN = 15;

/** The first line: what happened, and never a review that did not take place. */
const premiseOf = (record: ResultRecord): string => {
  if (record.repair === 'landed')
    return 'The loop passed it. Then one ferret went through the small notes. No other ferret reviewed the repair.';
  if (record.repair === 'not-landed')
    return 'The loop passed it. The repair of the small notes added nothing. No other ferret reviewed it.';
  if (record.byLoop) return 'The loop passed it: other ferrets reviewed it.';
  if (record.reviewed) return 'One other ferret reviewed it.';
  if (record.loopsOff === true) return 'It is finished.';
  return record.askedLoopNone === undefined
    ? 'Finished without a loop.'
    : `You asked for a loop. None could run: ${NO_LOOP_WHY[record.askedLoopNone]}.`;
};

/** What the owner reads under the title. */
export const resultWords = (record: ResultRecord): { readonly premise: string; readonly context: string } => {
  const words = plainWords(record.words);
  // A text with lines goes after an empty line, or its first mark (a heading, a list) would not be one.
  const from = `${record.by} says:${record.words.includes('\n') ? '\n\n' : ' '}`;
  const said = words === '' ? '' : record.byLoop ? words : `${from}${words}`;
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
/** The task and the time of the pass or the finish an item TELLS; `undefined` for another's entry, and for an item that only says an answer was not heard. */
export const parsePassEntry = (entry: string): { readonly task: TaskId; readonly at: number } | undefined => {
  const found = /^result:([A-Za-z0-9]+):([0-9]+)$/u.exec(entry);
  return found === null ? undefined : { task: found[1] as TaskId, at: Number(found[2]) };
};
/** The item that comes back when an answer to a result reached nobody; one per answer. */
export const unheardEntry = (id: TaskId, finish: Finish | undefined, answerId: string): string =>
  `${finish === undefined ? `${RESULT}${id}:0` : resultEntry(id, finish)}:${answerId.replace(/[^A-Za-z0-9]/gu, '').slice(0, 40)}`;
/** The task any item about a result is about, the ones that say an answer was not heard too. */
export const parseResultEntry = (entry: string): TaskId | undefined =>
  /^result:([A-Za-z0-9]+):[0-9]+(?::[A-Za-z0-9]*)?$/u.exec(entry)?.[1] as TaskId | undefined;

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
