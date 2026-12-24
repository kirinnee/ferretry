/**
 * THE ONE WAY AN ITEM IS PUT OFF OR BROUGHT BACK, for the clock on the item page and the deck's Later (one function, no second copy).
 *
 * - Later (`until` an instant): an agenda round is put off by its own reply, under the etag of the round THAT IS ON SCREEN, so a round
 *   rewritten since is refused, never parked unseen. The first Later moves the etag, so a Change reads it again, and goes only when the
 *   whole item is still the one on screen. Every other item is put off by the owner's snooze.
 * - Undo (`until` null): an unsnooze. On an agenda object the ferret's own route refuses it (the generic snooze verb is not for an
 *   agenda), so it goes by the owner's own machine route, which takes the item by its id.
 * - A line that broke after the reply went out is `maybe`: nobody knows, and nothing says "Back at".
 */

import { mayHaveArrived } from './agenda-call.ts';
import type { AgendaRuntime } from './agenda-runtime.ts';
import { type AgendaRound, answerAgendaRound, readAgendaRound } from './agenda-round.ts';
import type { AnswerOutcome } from './ask-answers.ts';
import { snoozeBody } from './ask-answer.ts';
import type { AskRow } from '../../contract/index.ts';
import type { DaemonId } from './machine.ts';

type Item = Pick<AskRow, 'id' | 'from' | 'about'> & Partial<AskRow>;

/** The agenda round on screen, and whether it was already put off once from here (its etag has moved since). */
export interface SeenRound {
  readonly round: AgendaRound;
  readonly again: boolean;
}

/** The whole item as it was read: its title and links as well as its words and rounds. */
const whole = ({ agenda }: AgendaRound): string => JSON.stringify(agenda);

/** The round as it is now, only if it still is the one that was seen. */
const sameNow = async (runtime: AgendaRuntime, seen: AgendaRound): Promise<AgendaRound> => {
  const now = await readAgendaRound(runtime.client, seen.id);
  if (now === undefined || now.state !== 'open') throw new Error('That round is not open any more.');
  if (whole(now) !== whole(seen)) throw new Error('It was rewritten meanwhile. Look at it again first.');
  return now;
};

/** `seen` is the round of an agenda object, `undefined` for every other item. */
export const laterAct = async (
  runtime: AgendaRuntime,
  daemon: DaemonId,
  item: Item,
  seen: SeenRound | undefined,
  until: string | null,
): Promise<AnswerOutcome> => {
  if (seen === undefined || until === null)
    return await runtime.answers.give(daemon, item, snoozeBody(item, until), seen !== undefined);
  const round = seen.again ? await sameNow(runtime, seen.round) : seen.round;
  try {
    await answerAgendaRound(runtime.client, round, { type: 'later', until });
    return 'sent';
  } catch (failure) {
    if (mayHaveArrived(failure)) return 'maybe';
    throw failure;
  }
};
