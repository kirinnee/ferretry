import { AskForbiddenError, AskRefusedError } from './api.ts';
import type { AnswerInput } from './input.ts';

/**
 * QUESTIONS WHOSE YES GIVES A RIGHT that cannot be taken back: a merge, a push to the default branch, a GitHub command that stands at Ask me, and a topic's "Keep going on its own" (its
 * lead then merges without asking). Such a yes is taken from a PAIRED DEVICE alone, which is the Ferretry app, on this computer too. `host` is not
 * enough: `fy` with the machine's own access, an approved Claude connector and a ferret that dropped its session key are all `host`. A question is
 * known by its stored raiser and raise key, never by its words. THE ONE LIST: a new question of this kind is one line here. It keeps its words
 * (`requireRaiserForRight`), and a yes names the version it was given to (`requireVersionForRight`).
 * GAP (docs/security.md): no lock against a program of the same user that pairs itself as a device.
 */
interface RightQuestion {
  readonly raiser: string;
  /** What its raise key starts with. */
  readonly key: string;
  /** The choices that give nothing: they are taken from everyone who may answer. */
  readonly no: readonly string[];
  /** What the key starts with when the yes cannot be taken back: the page then draws the yes as a dangerous press. */
  readonly final?: string;
}

/** What the key of a merge question and of a push question starts with. */
export const MERGE_QUESTION_KEY = 'merge-press:';

/** What the key of a question about a ferret's GitHub command (a row at Ask me) starts with. */
export const GH_QUESTION_KEY = 'gh-ask:';
/** The same for a command that nobody can take back: something is deleted, or everybody sees it at once. */
export const GH_FINAL_QUESTION_KEY = `${GH_QUESTION_KEY}final:`;
/** The same for a command whose yes can last a while. */
export const GH_LEAVE_QUESTION_KEY = `${GH_QUESTION_KEY}leave:`;
/** The button of such a question whose yes lasts one hour from the press. */
export const GH_FOR_HOUR = 'For 1 hour';
export const GH_HOUR_MS = 3_600_000;

const RIGHT_QUESTIONS: readonly RightQuestion[] = [
  { raiser: 'git-accounts', key: MERGE_QUESTION_KEY, no: ['No', 'no'] },
  { raiser: 'git-accounts', key: GH_QUESTION_KEY, no: ['No'], final: GH_FINAL_QUESTION_KEY },
  { raiser: 'board', key: 'board.autonomy:', no: ['ask'] },
];

export const ANSWER_IN_APP = 'Answer this one in the Ferretry app.';

/** Whether an act came from a paired device: the name Gate gives a device's own credential, and nothing else. */
export const isDevice = (by: string): boolean => /^device:./u.test(by);

export const WORDS_STAY = 'This question keeps its words: only the part of Ferretry that asked it can change them.';
export const READ_FIRST = 'Read this question again, then answer it.';

/** Which question it is: what is stored with it, never its words. */
interface Asked {
  readonly raiser: string;
  readonly raiseKey: string | null | undefined;
}
const rightOf = (question: Asked): RightQuestion | undefined =>
  RIGHT_QUESTIONS.find(each => each.raiser === question.raiser && question.raiseKey?.startsWith(each.key) === true);

/**
 * Whether a yes to it gives a right, whatever is answered. Two uses: it is always sent with its version, so that every page can name it; and it is
 * answered only where its whole item is read, never on the chat's message box.
 */
export const isRightQuestion = (question: {
  readonly raiser?: string | undefined;
  readonly raiseKey?: string | null | undefined;
}): boolean =>
  question.raiser !== undefined && rightOf({ raiser: question.raiser, raiseKey: question.raiseKey }) !== undefined;

/** Whether this answer gives the right the question is about. A question asked back, a dismissal and a no give nothing. */
function givesRight(question: Asked, answer: Pick<AnswerInput, 'effect' | 'choice'>): boolean {
  const right = rightOf(question);
  if (right === undefined) return false;
  if (answer.effect === 'reject' || answer.effect === 'needs-info' || answer.effect === 'dismiss') return false;
  return !(answer.effect === 'choose' && answer.choice !== undefined && right.no.includes(answer.choice));
}

/** How an answer to this question is drawn: `danger` where the yes cannot be taken back, `calm` for its no; `undefined`: as every answer. */
export function answerTone(
  question: { readonly raiser?: string | undefined; readonly raiseKey?: string | undefined },
  choice: string,
): 'danger' | 'calm' | undefined {
  const right = rightOf({ raiser: question.raiser ?? '', raiseKey: question.raiseKey });
  if (right?.final === undefined || question.raiseKey?.startsWith(right.final) !== true) return undefined;
  return right.no.includes(choice) ? 'calm' : 'danger';
}

/** When this answer would end if it were pressed `now`, for a yes that lasts from the press; `undefined`: nothing to say. */
export function answerEnd(
  question: { readonly raiser?: string | undefined; readonly raiseKey?: string | undefined },
  choice: string,
  now: number,
): number | undefined {
  const lasts = question.raiser === 'git-accounts' && question.raiseKey?.startsWith(GH_LEAVE_QUESTION_KEY) === true;
  return lasts && choice === GH_FOR_HOUR ? now + GH_HOUR_MS : undefined;
}

/** Refuses an answer that would give a right and is no device's. Asked before anything of the answer is stored, whichever door it came by. */
export function requireDeviceForRight(
  by: string,
  question: Asked,
  answer: Pick<AnswerInput, 'effect' | 'choice'>,
): void {
  if (!isDevice(by) && givesRight(question, answer)) throw new AskForbiddenError(ANSWER_IN_APP);
}

/** A yes that gives a right names the version of the words it was given to; the caller compares it with the version that stands. */
export function requireVersionForRight(
  question: Asked,
  answer: Pick<AnswerInput, 'effect' | 'choice' | 'version'>,
): void {
  if (answer.version === undefined && givesRight(question, answer))
    throw new AskRefusedError(READ_FIRST, 'ask_changed');
}

/** A question for a right keeps its words: its raiser alone writes them, not the owner's own access either. Asked at every write of an item. */
export function requireRaiserForRight(by: string, question: Asked): void {
  if (by !== question.raiser && rightOf(question) !== undefined) throw new AskForbiddenError(WORDS_STAY);
}
