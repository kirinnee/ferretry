/**
 * THE ONE WAY AN ITEM IS PUT OFF OR BROUGHT BACK, for the clock on the item page and the deck's Later (one function, no second copy).
 *
 * - Later (`until` an instant): an agenda round is put off by its own reply: the first under the etag the owner SAW; a Change under the
 *   round read afresh (the first Later moved the etag), only if it is the same round; every other item by the owner's snooze.
 * - Undo (`until` null): an unsnooze. On an agenda object the ferret's own route refuses it (the generic snooze verb is not for an
 *   agenda), so it goes by the owner's own machine route, which takes the item by its id.
 */

import type { AgendaRuntime } from './agenda-runtime.ts';
import { type AgendaRound, answerAgendaRound, readAgendaRound } from './agenda-round.ts';
import type { AnswerOutcome } from './ask-answers.ts';
import { snoozeBody } from './ask-answer.ts';
import type { AskRow } from '../../contract/index.ts';
import type { DaemonId } from './machine.ts';

type Item = Pick<AskRow, 'id' | 'from' | 'about'> & Partial<AskRow>;

export const laterAct = async (
  runtime: AgendaRuntime,
  daemon: DaemonId,
  item: Item,
  agenda: boolean,
  until: string | null,
  /** The round as the owner saw it: the first Later is sent under ITS etag, so a round rewritten since is refused, never parked unseen. */
  shown: AgendaRound | undefined,
  /** A Later was already sent for this item: a Change is read afresh (the first Later moved the etag) and must be the same round. */
  sentOnce: boolean,
): Promise<AnswerOutcome> => {
  if (agenda && until !== null) {
    if (shown === undefined) throw new Error('Still reading the round. Try again in a moment.');
    let round = shown;
    if (sentOnce) {
      const fresh = await readAgendaRound(runtime.client, item.id);
      if (
        fresh === undefined ||
        fresh.state !== 'open' ||
        JSON.stringify(fresh.action) !== JSON.stringify(shown.action)
      )
        throw new Error('That round changed. Look at it again.');
      round = fresh;
    }
    await answerAgendaRound(runtime.client, round, { type: 'later', until });
    return 'sent';
  }
  return await runtime.answers.give(daemon, item, snoozeBody(item, until), agenda && until === null);
};
