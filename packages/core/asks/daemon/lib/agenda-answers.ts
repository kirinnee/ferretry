import { createHash } from 'node:crypto';
import { type AnswerId, type AnswerInput, AskRefusedError } from '../../contract/v2/index.ts';

/**
 * ONE ATTEMPT AT A TIME (the Work model: an agenda is answered once per round, whatever the requests that try).
 *
 * The answer id an agenda's raiser receives is made from the agenda and the round, never from the request. The attempt being applied is
 * written on the round (`ask_objects.answering`) BEFORE the raiser hears of it, with who gave it, when, the words, the etag it was read
 * at and the request id it arrived under, so a restart finds it and settles it with the raiser by that same id before anything else
 * writes the agenda. While it is out EVERY reply to the agenda is refused (no retry joins or replaces it): it ends answered, with
 * its own reply, or open again, and a client reads the agenda to learn which.
 */
export const agendaAnswerId = (agenda: string, round: number): AnswerId =>
  `an_${createHash('sha256').update(`agenda\u0000${agenda}\u0000${round}`).digest('hex').slice(0, 24)}` as AnswerId;

/** The attempt a round is applying (see above): its id, its giver, its time, the request it came under, its words and the etag read. */
export interface PendingAnswer {
  readonly answerId: AnswerId;
  /** This ATTEMPT (the answer id is the round's, so a second attempt on the same round has the same one): only it may settle the round. */
  readonly attempt: string;
  readonly by: string;
  readonly at: string;
  readonly requestId: string;
  readonly answer: AnswerInput;
  /** What the owner's request really said, when the stored answer was enriched (files named by the machine): the request's digest is over THIS, so a retry of the same request id after a restart still finds its own stamp. */
  readonly said?: AnswerInput;
  /** The WHOLE etag the reply was read at (the agenda's id and its version). */
  readonly etag: string;
}

export const pendingOf = (stored: string | null): PendingAnswer | undefined =>
  stored === null ? undefined : (JSON.parse(stored) as PendingAnswer);

/** The rounds of an agenda's stored document, counted: the index of the round now being answered is one less. */
export const roundsIn = (bodyJson: string): number =>
  (JSON.parse(bodyJson) as { rounds: readonly unknown[] }).rounds.length;

/** The idempotency key of an agenda's reply: the agenda AND the request id, so one id on two agendas is two requests. */
export const receiptKey = (agenda: string, requestId: string): string => `${agenda}/${requestId}`;

/** What a reply's receipt is the identity of: the words AND the whole etag (the target's id and the version read). */
export const replyPayload = (
  answer: AnswerInput,
  etag: string,
): { readonly answer: AnswerInput; readonly etag: string } => ({
  answer,
  etag,
});

/** The id an etag names (`A7.v3` is `A7`'s third version), or `undefined` for text that is not an etag. */
export const etagTarget = (etag: string): string | undefined => {
  const at = etag.indexOf('.v');
  return at < 0 ? undefined : etag.slice(0, at);
};

/** What a reply says, without the version it was read at: two requests that say the same thing are the same reply. */
const replyKey = (answer: AnswerInput): string =>
  JSON.stringify([
    answer.effect,
    answer.choice ?? null,
    answer.text ?? null,
    answer.values === undefined ? null : Object.entries(answer.values).sort(([a], [b]) => (a < b ? -1 : 1)),
    // The same words with other files are ANOTHER answer: the files are part of what was said.
    answer.attachmentIds === undefined ? null : [...new Set(answer.attachmentIds)].sort(),
  ]);

export const sameReply = (a: AnswerInput, b: AnswerInput): boolean => replyKey(a) === replyKey(b);

const wordsOf = (answer: AnswerInput): string => `"${answer.choice ?? answer.text ?? answer.effect}"`;

/** Any reply, `later` or close that arrives while the round's attempt is out: refused, whatever its request id or words. */
export const pendingRefusal = (): AskRefusedError =>
  new AskRefusedError('an answer is being applied; read it again shortly', 'busy');

/** A different reply to a round already answered: refused, naming the recorded answer. */
export const recordedRefusal = (answerId: AnswerId, answer: AnswerInput, by: string | null): AskRefusedError =>
  new AskRefusedError(
    `this round was answered (${answerId}: ${wordsOf(answer)} by ${by ?? 'owner'}): it takes no other reply; the thread goes on with a new round`,
    'closed',
  );
