import { sha256Hex } from '../snapshot/sha256.ts';
import { AskForbiddenError, AskRefusedError } from './api.ts';
import { isOwner } from './authority.ts';
import type { AnswerInput } from './input.ts';

/**
 * QUESTIONS WHOSE YES GIVES A RIGHT that cannot be taken back: a merge, a push to the default branch, a GitHub command that stands at Ask me, and a topic's "Keep going on its own" (its
 * lead then merges without asking). Such a yes is taken from a PAIRED DEVICE alone, which is the Ferretry app, on this computer too. `host` is not
 * enough: everything that acts with the machine's own access is `host`, not only the owner's `fy`. A question is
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
  /** What the key starts with when the yes cannot be taken back: the page then draws the yes as a dangerous press. */
  readonly final?: string;
  /** Who may say yes. Left out is `device`, the strict one: a word that was forgotten opens nothing. */
  readonly who?: 'device' | 'owner';
}

/** What the key of a merge question and of a push question starts with. */
export const MERGE_QUESTION_KEY = 'merge-press:';
/**
 * Stands in the key of a question about a pull request right after {@link MERGE_QUESTION_KEY}, whoever asks it and at whatever head: how its questions are
 * found, and how a page knows that the pull request it names is the one the question is about. A push has none.
 */
export const pullMark = (repo: string, number: number): string =>
  `${sha256Hex(`${repo.toLowerCase()}#${String(number)}`).slice(0, 24)}:`;

/** What the key of a question about a ferret's GitHub command (a row at Ask me) starts with. */
export const GH_QUESTION_KEY = 'gh-ask:';
/** The same for a command that nobody can take back: something is deleted, or everybody sees it at once. */
export const GH_FINAL_QUESTION_KEY = `${GH_QUESTION_KEY}final:`;
/** The same for a command whose yes can last a while. */
export const GH_LEAVE_QUESTION_KEY = `${GH_QUESTION_KEY}leave:`;
/** The button of such a question whose yes lasts one hour from the press. */
export const GH_FOR_HOUR = 'For 1 hour';
export const GH_HOUR_MS = 3_600_000;
/** The button whose yes lasts until the next midnight of the computer that asks. */
export const GH_FOR_TODAY = 'For today';
const DAY_MINUTES = 1_440;
/**
 * Stands in the raise key of such a question after what it is about: at which minute of the UTC day that computer's day ends. So a page on a
 * device in another zone can tell that moment. It is only told by it: the end that counts is the computer's own. Where the clocks change on
 * the very night a question stays open, the page is that hour off.
 */
export const dayEndMark = (midnight: number): string => `d${Math.floor(midnight / 60_000) % DAY_MINUTES}:`;
const DAY_END = /^[0-9a-f]+:d([0-9]{1,4}):/u;

/** What the key of a call a ferret was refused starts with (the kernel's `BYPASS_KEY_PREFIX`; a test compares them): its yes runs that call. */
export const BYPASS_QUESTION_KEY = 'bypass:';

const RIGHT_QUESTIONS: readonly RightQuestion[] = [
  { raiser: 'git-accounts', key: MERGE_QUESTION_KEY, no: ['No', 'no'] },
  { raiser: 'git-accounts', key: GH_QUESTION_KEY, no: ['No'], final: GH_FINAL_QUESTION_KEY },
  { raiser: 'kernel', key: BYPASS_QUESTION_KEY, no: ['No', 'Not now'] },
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

/** The choices of such a question that give nothing; `undefined`: it is no such question. */
export const rightNo = (question: {
  readonly raiser: string;
  readonly raiseKey: string | null | undefined;
}): readonly string[] | undefined => rightOf(question)?.no;

/**
 * Whether a yes to it gives a right, whatever is answered. Two uses: it is always sent with its version, so that every page can name it; and it is
 * answered only where its whole item is read, never on the chat's message box.
 */
export const isRightQuestion = (question: {
  readonly raiser?: string | undefined;
  readonly raiseKey?: string | null | undefined;
}): boolean =>
  question.raiser !== undefined && rightOf({ raiser: question.raiser, raiseKey: question.raiseKey }) !== undefined;

/**
 * Whether an item may be answered in a chat, WITHOUT being opened in the app: only what a ferret asks for itself. What a part of the program asks
 * (a merge, a GitHub command, a held setting, a Request) and what gives a right is read in its item first. ONE RULE for the ferret's own chat
 * in the app and for an app that reaches this computer over the MCP server.
 */
export const answeredInChat = (ask: {
  readonly raisedBy: string;
  readonly raiser?: string | undefined;
  readonly raiseKey?: string | null | undefined;
  readonly request?: unknown;
  /** How many acts wait on the item: they are pressed where the thing itself is read. */
  readonly acts?: number | undefined;
}): boolean => ask.raisedBy === 'agent' && ask.request === undefined && (ask.acts ?? 0) === 0 && !isRightQuestion(ask);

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
  if (question.raiser !== 'git-accounts' || question.raiseKey?.startsWith(GH_LEAVE_QUESTION_KEY) !== true)
    return undefined;
  if (choice === GH_FOR_HOUR) return now + GH_HOUR_MS;
  const minute = DAY_END.exec(question.raiseKey.slice(GH_LEAVE_QUESTION_KEY.length))?.[1];
  if (choice !== GH_FOR_TODAY || minute === undefined) return undefined;
  const day = DAY_MINUTES * 60_000;
  const end = Math.floor(now / day) * day + Number(minute) * 60_000;
  return end > now ? end : end + day;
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
