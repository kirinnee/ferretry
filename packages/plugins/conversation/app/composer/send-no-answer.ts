/**
 * THE POST OF A SEND HAS A LIMIT. A request that was sent and never answered held its message at "sending" for good, and
 * the messages behind it with it. The most one send takes at the computer is about 31 s (the pane's ready wait, the
 * composer window, three presses of Enter and the settle); a send standing behind another of the same id waits for that
 * one first. 90 s is three times that and above the 60 s a person's delivery lease runs, so a send is only cut when
 * something else is wrong.
 *
 * What the cut does: the page stops WAITING (the computer's handler runs to its end whatever the page does — there is no
 * cancel on the wire) and the message waits for a connection like any other that got no answer, to go again under the
 * SAME id: the computer answers a repeat of an id from its first record, so the ferret gets it once.
 */
export const SEND_ANSWER_LIMIT_MS = 90_000;

/** What the person reads while it waits to go again: the connection is there, the computer has not answered. */
export const NO_ANSWER_REASON = 'no answer yet, trying again';

const NO_ANSWER_NAME = 'SendNoAnswerError';

/** The send was given up on after {@link SEND_ANSWER_LIMIT_MS}: nothing is known about it, so it goes again under its id. */
export class SendNoAnswerError extends Error {
  constructor() {
    super(`the computer did not answer the send within ${Math.round(SEND_ANSWER_LIMIT_MS / 1000)} s`);
    this.name = NO_ANSWER_NAME;
  }
}

export const isNoAnswer = (error: unknown): boolean => error instanceof Error && error.name === NO_ANSWER_NAME;
