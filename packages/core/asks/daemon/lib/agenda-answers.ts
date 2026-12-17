import { createHash } from 'node:crypto';
import { type AnswerId, type AnswerInput, AskRefusedError } from '../../contract/v2/index.ts';

/**
 * ONE ANSWER PER ROUND (the Work model: an agenda is answered once per round, whatever the requests that try).
 *
 * The answer id an agenda's raiser receives is made from the agenda and the round, never from the request: a raiser that applies an
 * answer by its id can therefore apply AT MOST ONE to a round, across restarts and across fresh request ids. The answer being applied
 * is written on the round (`ask_objects.answering`) BEFORE the raiser hears of it, with who gave it, when, the words and the request
 * id it arrived under, so a restart finds it and settles it with the raiser by that same id before anything else writes the agenda.
 */
export const agendaAnswerId = (agenda: string, round: number): AnswerId =>
  `an_${createHash('sha256').update(`agenda\u0000${agenda}\u0000${round}`).digest('hex').slice(0, 24)}` as AnswerId;

/** The answer a round is applying (see above): its id, its giver, its time, the request it came under, and its words. */
export interface PendingAnswer {
  readonly answerId: AnswerId;
  readonly by: string;
  readonly at: string;
  readonly requestId: string;
  readonly answer: AnswerInput;
}

export const pendingOf = (stored: string | null): PendingAnswer | undefined =>
  stored === null ? undefined : (JSON.parse(stored) as PendingAnswer);

/** The rounds of an agenda's stored document, counted: the index of the round now being answered is one less. */
export const roundsIn = (bodyJson: string): number =>
  (JSON.parse(bodyJson) as { rounds: readonly unknown[] }).rounds.length;

/** What a reply says, without the version it was read at: two requests that say the same thing are the same reply. */
const replyKey = (answer: AnswerInput): string =>
  JSON.stringify([
    answer.effect,
    answer.choice ?? null,
    answer.text ?? null,
    answer.values === undefined ? null : Object.entries(answer.values).sort(([a], [b]) => (a < b ? -1 : 1)),
  ]);

export const sameReply = (a: AnswerInput, b: AnswerInput): boolean => replyKey(a) === replyKey(b);

const wordsOf = (answer: AnswerInput): string => `"${answer.choice ?? answer.text ?? answer.effect}"`;

/** A reply or a close that arrives while the round's answer is out: refused, naming that answer. */
export const pendingRefusal = (pending: PendingAnswer): AskRefusedError =>
  new AskRefusedError(
    `this round is being answered (${pending.answerId}: ${wordsOf(pending.answer)} by ${pending.by}): it takes no different reply and no close until that answer is recorded or refused`,
    'busy',
  );

/** A different reply to a round already answered: refused, naming the recorded answer. */
export const recordedRefusal = (answerId: AnswerId, answer: AnswerInput, by: string | null): AskRefusedError =>
  new AskRefusedError(
    `this round was answered (${answerId}: ${wordsOf(answer)} by ${by ?? 'owner'}): it takes no other reply; the thread goes on with a new round`,
    'closed',
  );
