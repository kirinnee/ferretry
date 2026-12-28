import { AskForbiddenError, AskRefusedError } from './api.ts';
import { isOwner } from './authority.ts';
import type { AnswerInput } from './input.ts';

/**
 * QUESTIONS WHOSE YES GIVES A RIGHT that cannot be taken back: a merge, a push to the default branch, and a topic's "Keep going on its own" (its
 * lead then merges without asking). Such a yes is taken from a PAIRED DEVICE alone, which is the Ferretry app, on this computer too. `host` is not
 * enough: `fy` with the machine's own access, an approved Claude connector and a ferret that dropped its session key are all `host`. A question is
 * known by its stored raiser and raise key, never by its words. THE ONE LIST: a new question of this kind is one line here. It keeps its words
 * (`requireRaiserForRight`), and a yes names the version it was given to (`requireVersionForRight`).
 * A line may say `who: 'owner'`: its yes lets nothing run or merge by itself, so the owner gives it from `fy` too. Everything else holds for it as well.
 * GAP (docs/security.md): no lock against a program of the same user that pairs itself as a device.
 */
interface RightQuestion {
  readonly raiser: string;
  /** What its raise key starts with. */
  readonly key: string;
  /** The choices that give nothing: they are taken from everyone who may answer. */
  readonly no: readonly string[];
  /** Who may say yes. Left out is `device`, the strict one: a word that was forgotten opens nothing. */
  readonly who?: 'device' | 'owner';
}

/** What the key of a merge question and of a push question starts with. */
export const MERGE_QUESTION_KEY = 'merge-press:';

const RIGHT_QUESTIONS: readonly RightQuestion[] = [
  { raiser: 'git-accounts', key: MERGE_QUESTION_KEY, no: ['No', 'no'] },
  { raiser: 'board', key: 'board.autonomy:', no: ['ask'] },
  // The yes to a design (`board.design:<task>:v<version>`): the task goes to its spec, and the spec is asked about by its own rules.
  { raiser: 'board', key: 'board.design:', no: ['change', 'not-now'], who: 'owner' },
];

export const ANSWER_IN_APP = 'Answer this one in the Ferretry app.';
export const OWNER_ANSWERS = 'Only the owner answers this one.';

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

/** Whether a yes to it gives a right: it is always sent with its version, so that every page can name it. */
export const isRightQuestion = (question: Asked): boolean => rightOf(question) !== undefined;

/** Whether this answer gives the right the question is about. A question asked back, a dismissal and a no give nothing. */
function givesRight(question: Asked, answer: Pick<AnswerInput, 'effect' | 'choice'>): boolean {
  const right = rightOf(question);
  if (right === undefined) return false;
  if (answer.effect === 'reject' || answer.effect === 'needs-info' || answer.effect === 'dismiss') return false;
  return !(answer.effect === 'choose' && answer.choice !== undefined && right.no.includes(answer.choice));
}

/** Refuses an answer that would give a right and comes from nobody who may give it: a paired device, or the owner where the line says so. Asked before anything of the answer is stored, whichever door it came by. */
export function requireDeviceForRight(
  by: string,
  question: Asked,
  answer: Pick<AnswerInput, 'effect' | 'choice'>,
): void {
  if (!givesRight(question, answer)) return;
  if (rightOf(question)?.who === 'owner') {
    if (!isOwner(by)) throw new AskForbiddenError(OWNER_ANSWERS);
  } else if (!isDevice(by)) throw new AskForbiddenError(ANSWER_IN_APP);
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
