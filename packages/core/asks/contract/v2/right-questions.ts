import { AskForbiddenError } from './api.ts';
import type { AnswerInput } from './input.ts';

/**
 * QUESTIONS WHOSE YES GIVES A RIGHT that cannot be taken back: a merge, a push to the default branch, a GitHub command that stands at Ask me, and a topic's "Keep going on its own" (its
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
  /** What the key starts with when the yes cannot be taken back: the page then draws the yes as a dangerous press. */
  readonly final?: string;
}

/** What the key of a merge question and of a push question starts with. */
export const MERGE_QUESTION_KEY = 'merge-press:';

/** What the key of a question about a ferret's GitHub command (a row at Ask me) starts with. */
export const GH_QUESTION_KEY = 'gh-ask:';
/** The same for a command that nobody can take back: something is deleted, or everybody sees it at once. */
export const GH_FINAL_QUESTION_KEY = `${GH_QUESTION_KEY}final:`;

const RIGHT_QUESTIONS: readonly RightQuestion[] = [
  { raiser: 'git-accounts', key: MERGE_QUESTION_KEY, no: ['No', 'no'] },
  { raiser: 'git-accounts', key: GH_QUESTION_KEY, no: ['No'], final: GH_FINAL_QUESTION_KEY },
  { raiser: 'board', key: 'board.autonomy:', no: ['ask'] },
];

export const ANSWER_IN_APP = 'Answer this one in the Ferretry app.';

/** Whether an act came from a paired device: the name Gate gives a device's own credential, and nothing else. */
export const isDevice = (by: string): boolean => /^device:./u.test(by);

/** How an answer to this question is drawn: `danger` where the yes cannot be taken back, `calm` for its no; `undefined`: as every answer. */
export function answerTone(
  question: { readonly raiser?: string | undefined; readonly raiseKey?: string | undefined },
  choice: string,
): 'danger' | 'calm' | undefined {
  const right = RIGHT_QUESTIONS.find(
    each =>
      each.raiser === question.raiser && each.final !== undefined && question.raiseKey?.startsWith(each.final) === true,
  );
  return right === undefined ? undefined : right.no.includes(choice) ? 'calm' : 'danger';
}

/** Refuses an answer that would give a right and is no device's. Asked before anything of the answer is stored, whichever door it came by. */
export function requireDeviceForRight(
  by: string,
  question: { readonly raiser: string; readonly raiseKey: string | null | undefined },
  answer: Pick<AnswerInput, 'effect' | 'choice'>,
): void {
  if (isDevice(by)) return;
  const right = RIGHT_QUESTIONS.find(
    each => each.raiser === question.raiser && question.raiseKey?.startsWith(each.key) === true,
  );
  if (right === undefined) return;
  // A question asked back and a dismissal answer nothing.
  if (answer.effect === 'reject' || answer.effect === 'needs-info' || answer.effect === 'dismiss') return;
  if (answer.effect === 'choose' && answer.choice !== undefined && right.no.includes(answer.choice)) return;
  throw new AskForbiddenError(ANSWER_IN_APP);
}
