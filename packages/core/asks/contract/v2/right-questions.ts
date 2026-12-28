import { AskForbiddenError } from './api.ts';
import type { AnswerInput } from './input.ts';

/**
 * QUESTIONS WHOSE YES GIVES A RIGHT that cannot be taken back: a merge, a push to the default branch, and a topic's "Keep going on its own" (its
 * lead then merges without asking). Such a yes is taken from a PAIRED DEVICE alone, which is the Ferretry app, on this computer too. `host` is not
 * enough: `fy` with the machine's own access, an approved Claude connector and a ferret that dropped its session key are all `host`. A question is
 * known by its stored raiser and raise key, never by its words. THE ONE LIST: a new question of this kind is one line here.
 * GAP (docs/security.md): no lock against a program of the same user that pairs itself as a device.
 */
interface RightQuestion {
  readonly raiser: string;
  /** What its raise key starts with. */
  readonly key: string;
  /** The choices that give nothing: they are taken from everyone who may answer. */
  readonly no: readonly string[];
}

/** What the key of a merge question and of a push question starts with. */
export const MERGE_QUESTION_KEY = 'merge-press:';

const RIGHT_QUESTIONS: readonly RightQuestion[] = [
  { raiser: 'git-accounts', key: MERGE_QUESTION_KEY, no: ['No', 'no'] },
  { raiser: 'board', key: 'board.autonomy:', no: ['ask'] },
];

export const ANSWER_IN_APP = 'Answer this one in the Ferretry app.';

/** Whether an act came from a paired device: the name Gate gives a device's own credential, and nothing else. */
export const isDevice = (by: string): boolean => /^device:./u.test(by);

const rightOf = (question: {
  readonly raiser?: string | undefined;
  readonly raiseKey?: string | null | undefined;
}): RightQuestion | undefined =>
  RIGHT_QUESTIONS.find(each => each.raiser === question.raiser && question.raiseKey?.startsWith(each.key) === true);

/** Whether a yes to this question gives a right: it is then answered only where its whole item is read, never by a short way past it. */
export const givesRight = (question: Parameters<typeof rightOf>[0]): boolean => rightOf(question) !== undefined;

/** Refuses an answer that would give a right and is no device's. Asked before anything of the answer is stored, whichever door it came by. */
export function requireDeviceForRight(
  by: string,
  question: { readonly raiser: string; readonly raiseKey: string | null | undefined },
  answer: Pick<AnswerInput, 'effect' | 'choice'>,
): void {
  if (isDevice(by)) return;
  const right = rightOf(question);
  if (right === undefined) return;
  // A question asked back and a dismissal answer nothing.
  if (answer.effect === 'reject' || answer.effect === 'needs-info' || answer.effect === 'dismiss') return;
  if (answer.effect === 'choose' && answer.choice !== undefined && right.no.includes(answer.choice)) return;
  throw new AskForbiddenError(ANSWER_IN_APP);
}
