/**
 * WHAT THE OWNER READS OF A FINISHED JOB (docs/board.md "A job's result reaches the owner"): a tiny one, and a bigger one that was decided to
 * need no loop. Its ferret does it and tells the owner with one item. When no item tells it, the result stands on the task to be read, in the ferret's own closing
 * words: "Nova says: …". The Board has not seen what the ferret says it checked, so the words stay the ferret's; it
 * judges nothing and warns of nothing. Pure and total; the service is `job-result-service.ts`.
 */
import { clipAtWord } from '@ferretry/core-asks/contract/v2';
import { DONE_PREFIX, formatTaskRef, type Task, type TaskId } from '../../../contract/index.ts';
import { effectiveAssignee, isDoneNote } from '../board/index.ts';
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
  /** A Discovery: its answer is the result, and the tasks that came out of it are named. No word of a loop or a review: it changed nothing. */
  readonly answer?: { readonly next: readonly TaskId[] };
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

/** What the owner reads under the title. */
export const resultWords = (record: ResultRecord): { readonly premise: string; readonly context: string } => ({
  premise: [
    ...(record.notCommitted === true ? [NOT_COMMITTED] : []),
    record.answer !== undefined
      ? record.answer.next.length === 0
        ? 'This is what was found.'
        : `This is what was found. Goes on in ${record.answer.next.map(id => formatTaskRef({ id })).join(', ')}.`
      : record.loopsOff === true
        ? 'It is finished.'
        : record.reviewed
          ? 'One other ferret reviewed it.'
          : record.askedLoopNone === undefined
            ? 'Finished without a loop.'
            : `You asked for a loop. None could run: ${NO_LOOP_WHY[record.askedLoopNone]}.`,
  ].join(' '),
  // A text with lines goes after an empty line, or its first mark (a heading, a list) would not be one.
  context:
    record.words.trim() === ''
      ? ''
      : `${record.by} says:${record.words.includes('\n') ? '\n\n' : ' '}${plainWords(record.words)}`,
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

/**
 * From when an item of a ferret ABOVE the one that did it can be its result: the first pull request of this work, else the last done of the ferret that did
 * it, else the finish. What it wrote before is that the work began, a question about it, or a half that went back. A lead shows the owner what is ready and moves the
 * task after that, a moment later or with a merge hours later. The story a task is read with has its newest events only: with none of these among them it is the
 * finish, so the lead is asked once more.
 */
export const shownFrom = (task: Pick<Task, 'history' | 'owner' | 'assignee'>, finish: Finish): string => {
  const pull = task.history.find(
    event => event.type === 'linked' && event.field === 'pr' && Date.parse(event.at) >= Date.parse(finish.begunAt),
  );
  if (pull !== undefined && Date.parse(pull.at) < Date.parse(finish.at)) return pull.at;
  const ferret = effectiveAssignee(task);
  const done = task.history.findLast(
    event =>
      isDoneNote(event) &&
      event.actor.kind === 'ferret' &&
      event.actor.ferret === ferret &&
      Date.parse(event.at) >= Date.parse(finish.begunAt) &&
      Date.parse(event.at) < Date.parse(finish.at),
  );
  return done?.at ?? finish.at;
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
/** The entry of an item about a result; the longer ones came back when an answer had reached nobody, before that went to the task. */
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
  /** When it was last rewritten, for one that names the task it is read for; absent: it stands as it was raised. */
  readonly written?: string;
  /** Whether it only wants to be read. */
  readonly gotIt: boolean;
  /** The ferret that raised it; absent: the one whose items were asked for. */
  readonly by?: string;
}

/** Whether the owner reads the result of this job there already, so that nothing more is said. */
export const tellsResult = (id: TaskId, finish: Finish, item: OwnItem): boolean => {
  if (item.tasks.includes(id) && (item.gotIt || item.offersCommit)) return true;
  if (item.tasks.length > 0 && !item.tasks.includes(id)) return false;
  return (
    Date.parse(item.written ?? item.at) >= Date.parse(finish.begunAt) && (item.gotIt || item.open || item.offersCommit)
  );
};
