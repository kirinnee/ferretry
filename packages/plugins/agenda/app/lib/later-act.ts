/**
 * THE ONE WAY AN ITEM IS PUT OFF OR BROUGHT BACK, for the clock on the item page and the deck's Later (one function, no second copy).
 *
 * - Later (`until` an instant): an agenda round is put off by its own reply, under the etag of the round as it is NOW (read afresh,
 *   because the first Later moves the etag and a Change comes after it); every other item by the owner's snooze.
 * - Undo (`until` null): an unsnooze. On an agenda object the ferret's own route refuses it (the generic snooze verb is not for an
 *   agenda), so it goes by the owner's own machine route, which takes the item by its id.
 */

import type { AgendaRuntime } from './agenda-runtime.ts';
import { answerAgendaRound, readAgendaRound } from './agenda-round.ts';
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
): Promise<AnswerOutcome> => {
  if (agenda && until !== null) {
    const round = await readAgendaRound(runtime.client, item.id);
    if (round === undefined || round.state !== 'open') throw new Error('That round is not open any more.');
    await answerAgendaRound(runtime.client, round, { type: 'later', until });
    return 'sent';
  }
  return await runtime.answers.give(daemon, item, snoozeBody(item, until), agenda && until === null);
};
